#!/usr/bin/env node
/**
 * update-youtube-thumbnails.mjs
 *
 * Updates thumbnails of existing YouTube channel videos to use their matching
 * article banner (1280x720 16:9 JPEG via wsrv.nl, no logo fallback).
 *
 * Modes:
 *   node scripts/update-youtube-thumbnails.mjs --dry-run [--limit N]
 *   node scripts/update-youtube-thumbnails.mjs --migrate [--limit N] [--resume]
 */

import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import { createRequire } from 'module';

// ── Load .env.local if present ─────────────────────────────────────────────────
const envFile = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envFile)) {
  const lines = fs.readFileSync(envFile, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

const require = createRequire(import.meta.url);
const { google } = require('googleapis');
const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');

// ── CLI Args ───────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const isMigrate = args.includes('--migrate');
const isResume = args.includes('--resume');

const limitIdx = args.indexOf('--limit');
const limitCount = limitIdx !== -1 && args[limitIdx + 1] ? parseInt(args[limitIdx + 1], 10) : Infinity;

if (!isDryRun && !isMigrate) {
  console.log('Usage:');
  console.log('  node scripts/update-youtube-thumbnails.mjs --dry-run [--limit N]');
  console.log('  node scripts/update-youtube-thumbnails.mjs --migrate [--limit N] [--resume]');
  process.exit(1);
}

const BASE_URL = 'https://www.indigoblueprint.my.id';
const CHECKPOINT_KEY = 'podcast/youtube-thumb-state.json';
const BUCKET = process.env.R2_BUCKET_NAME || 'theta-indigo';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Init R2 (for checkpoint) ───────────────────────────────────────────────────
const hasR2 = Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
const s3 = hasR2
  ? new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    })
  : null;

async function loadCheckpoint() {
  if (!s3) return { processed: [], failed: [], updatedAt: null };
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: CHECKPOINT_KEY }));
    return JSON.parse(await res.Body.transformToString());
  } catch {
    return { processed: [], failed: [], updatedAt: null };
  }
}

async function saveCheckpoint(state) {
  if (!s3) return;
  state.updatedAt = new Date().toISOString();
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: CHECKPOINT_KEY,
      Body: JSON.stringify(state, null, 2),
      ContentType: 'application/json',
    })
  );
}

// ── D1 Helpers ─────────────────────────────────────────────────────────────────
async function queryD1(sql, params = []) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !databaseId || !apiToken) {
    throw new Error('Missing CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, or CLOUDFLARE_API_TOKEN');
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  if (!res.ok) throw new Error(`D1 API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  return json.result?.[0]?.results || [];
}

async function preloadArticles() {
  console.log('📡 Loading articles from Cloudflare D1...');
  const byId = new Map();
  const byNormTitle = new Map();
  let offset = 0;
  const pageSize = 500;
  while (true) {
    const rows = await queryD1(
      `SELECT id, title, bannerR2Url, imageUrlLandscape FROM blogs LIMIT ${pageSize} OFFSET ${offset}`
    );
    for (const r of rows) {
      byId.set(r.id.toLowerCase(), r);
      const norm = normalizeTitle(r.title);
      if (norm && !byNormTitle.has(norm)) byNormTitle.set(norm, r);
    }
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  console.log(`✅ Loaded ${byId.size} articles from D1`);
  return { byId, byNormTitle };
}

function normalizeTitle(t) {
  return (t || '')
    .toLowerCase()
    .replace(/\|.*$/, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toAbsoluteBannerUrl(rawUrl, articleId) {
  const candidate = rawUrl || `/api/r2/article-banners/${articleId}-landscape.webp`;
  if (candidate.includes('.r2.dev/')) {
    return `${BASE_URL}/api/r2/${candidate.split('.r2.dev/')[1]}`;
  }
  if (candidate.startsWith('/')) {
    return `${BASE_URL}${candidate}`;
  }
  return candidate;
}

// ── YouTube Client ─────────────────────────────────────────────────────────────
function getYouTubeClient() {
  const clientId = process.env.YOUTUBE_CLIENT_ID;
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET;
  const refreshToken = process.env.YOUTUBE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Missing YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, or YOUTUBE_REFRESH_TOKEN');
  }
  const oauth2Client = new google.auth.OAuth2(
    clientId,
    clientSecret,
    'https://developers.google.com/oauthplayground'
  );
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  return google.youtube({ version: 'v3', auth: oauth2Client });
}

async function listAllChannelVideos(youtube) {
  console.log('📺 Fetching channel uploads playlist...');
  const chRes = await youtube.channels.list({ part: ['contentDetails', 'snippet'], mine: true });
  const channel = chRes.data.items?.[0];
  if (!channel) throw new Error('No YouTube channel found for this OAuth token');

  const uploadsId = channel.contentDetails.relatedPlaylists.uploads;
  console.log(`✅ Channel: "${channel.snippet.title}" (uploads playlist: ${uploadsId})`);

  const videos = [];
  let pageToken;
  do {
    const plRes = await youtube.playlistItems.list({
      part: ['snippet'],
      playlistId: uploadsId,
      maxResults: 50,
      pageToken,
    });
    for (const item of plRes.data.items || []) {
      videos.push({
        videoId: item.snippet.resourceId.videoId,
        title: item.snippet.title || '',
        description: item.snippet.description || '',
        publishedAt: item.snippet.publishedAt,
      });
    }
    pageToken = plRes.data.nextPageToken;
  } while (pageToken);

  console.log(`📊 Found ${videos.length} total videos on channel`);
  return videos;
}

function matchArticle(video, { byId, byNormTitle }) {
  // 1. Match by /blog/{id} URL in description
  const urlMatch = video.description.match(/\/blog\/([a-z0-9-]+)/i);
  if (urlMatch && byId.has(urlMatch[1].toLowerCase())) {
    return byId.get(urlMatch[1].toLowerCase());
  }
  // 2. Match by normalized title
  const norm = normalizeTitle(video.title);
  if (byNormTitle.has(norm)) {
    return byNormTitle.get(norm);
  }
  return null;
}

// ── Main ───────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n🎬 YouTube Thumbnail Updater (${isDryRun ? 'DRY-RUN' : 'MIGRATE'})`);
  const youtube = getYouTubeClient();
  const [articles, videos] = await Promise.all([
    preloadArticles(),
    listAllChannelVideos(youtube),
  ]);

  const state = isResume ? await loadCheckpoint() : { processed: [], failed: [], updatedAt: null };
  const processedSet = new Set(state.processed || []);
  if (isResume) {
    console.log(`📌 Checkpoint loaded: ${processedSet.size} videos already updated`);
  }

  const targets = videos.filter((v) => !(isResume && processedSet.has(v.videoId))).slice(0, limitCount);
  console.log(`🎯 Videos to inspect: ${targets.length}\n`);

  let updated = 0;
  let unmatched = 0;
  let failed = 0;

  for (let i = 0; i < targets.length; i++) {
    const v = targets[i];
    const prefix = `[${i + 1}/${targets.length}] ${v.videoId}`;
    const article = matchArticle(v, articles);

    if (!article) {
      unmatched++;
      console.log(`  ⚠️  ${prefix}: no matching article for "${v.title.slice(0, 50)}"`);
      continue;
    }

    const absBanner = toAbsoluteBannerUrl(article.imageUrlLandscape || article.bannerR2Url, article.id);
    const thumbUrl = `https://wsrv.nl/?url=${encodeURIComponent(absBanner)}&w=1280&h=720&fit=cover&a=attention&output=jpg&q=85`;

    try {
      const res = await fetch(thumbUrl, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${thumbUrl}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 5000 || buf.length > 2 * 1024 * 1024) {
        throw new Error(`Unexpected thumbnail size: ${buf.length} bytes`);
      }

      if (isDryRun) {
        console.log(`  [DRY-RUN] ${prefix} "${v.title.slice(0, 40)}" → ${Math.round(buf.length / 1024)}KB JPG (${article.id})`);
        updated++;
      } else {
        await youtube.thumbnails.set({
          videoId: v.videoId,
          media: {
            mimeType: 'image/jpeg',
            body: Readable.from(buf),
          },
        });
        console.log(`  ✅ ${prefix} "${v.title.slice(0, 40)}" → updated (${Math.round(buf.length / 1024)}KB)`);
        updated++;
        processedSet.add(v.videoId);
        state.processed.push(v.videoId);
        if (updated % 10 === 0) await saveCheckpoint(state);
      }
    } catch (err) {
      failed++;
      console.error(`  ❌ ${prefix} failed: ${err.message}`);
      state.failed.push({ videoId: v.videoId, reason: err.message });
    }

    await sleep(500);
  }

  if (!isDryRun) await saveCheckpoint(state);

  console.log('\n────────────────────────────────────────────────');
  console.log(`📋 Summary (${isDryRun ? 'DRY-RUN' : 'MIGRATE'}):`);
  console.log(`   Updated:   ${updated}`);
  console.log(`   Unmatched: ${unmatched}`);
  console.log(`   Failed:    ${failed}`);
  console.log('────────────────────────────────────────────────\n');
}

main().catch((err) => {
  console.error('💥 Fatal error:', err);
  process.exit(1);
});
