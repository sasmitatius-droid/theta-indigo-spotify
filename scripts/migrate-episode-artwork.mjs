#!/usr/bin/env node
/**
 * migrate-episode-artwork.mjs
 *
 * Migrates old Firestore podcast episodes to store their matching article
 * bannerUrl (normalized to https://www.indigoblueprint.my.id/api/r2/...)
 * without altering GUIDs, pubDates, audio URLs, titles, or descriptions.
 *
 * Modes:
 *   node scripts/migrate-episode-artwork.mjs --dry-run [--limit N]
 *   node scripts/migrate-episode-artwork.mjs --migrate [--limit N] [--resume] [--force]
 *   node scripts/migrate-episode-artwork.mjs --verify [--limit N]
 */

import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';

// ── Load .env.local ────────────────────────────────────────────────────────────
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
const admin = require('firebase-admin');
const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');

// ── CLI Args ───────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const isMigrate = args.includes('--migrate');
const isVerify = args.includes('--verify');
const isResume = args.includes('--resume');
const isForce = args.includes('--force');

const limitIdx = args.indexOf('--limit');
const limitCount = limitIdx !== -1 && args[limitIdx + 1] ? parseInt(args[limitIdx + 1], 10) : Infinity;

if (!isDryRun && !isMigrate && !isVerify) {
  console.log('Usage:');
  console.log('  node scripts/migrate-episode-artwork.mjs --dry-run [--limit N]');
  console.log('  node scripts/migrate-episode-artwork.mjs --migrate [--limit N] [--resume] [--force]');
  console.log('  node scripts/migrate-episode-artwork.mjs --verify [--limit N]');
  process.exit(1);
}

// ── Constants ──────────────────────────────────────────────────────────────────
const PODCAST_WEBSITE = 'https://www.indigoblueprint.my.id';
const PROXY_BASE = `${PODCAST_WEBSITE}/api/r2`;
const CHECKPOINT_KEY = 'podcast/migration-artwork-state.json';
const BUCKET = process.env.R2_BUCKET_NAME || 'theta-indigo';

// ── Init Firebase ──────────────────────────────────────────────────────────────
const rawFirebase = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!rawFirebase) {
  console.error('❌ FIREBASE_SERVICE_ACCOUNT_JSON not set');
  process.exit(1);
}
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(rawFirebase)) });
const db = admin.firestore();

// ── Init R2 ────────────────────────────────────────────────────────────────────
const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

// ── Helpers ────────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toProxyUrl(url) {
  if (!url) return '';
  if (url.includes('.r2.dev/')) {
    const key = url.split('.r2.dev/')[1];
    return `${PROXY_BASE}/${key}`;
  }
  if (url.startsWith('/api/r2/')) {
    return `${PODCAST_WEBSITE}${url}`;
  }
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return url;
  }
  // Treat bare key as R2 key
  return `${PROXY_BASE}/${url.replace(/^\/+/, '')}`;
}

async function withRetry(fn, retries = 3, baseDelayMs = 1000) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const delay = Math.min(baseDelayMs * Math.pow(2, attempt), 30000);
        await sleep(delay);
      }
    }
  }
  throw lastErr;
}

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
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql, params }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`D1 API ${res.status}: ${text.slice(0, 200)}`);
  }

  const json = await res.json();
  if (!json.success) {
    throw new Error(`D1 query failed: ${JSON.stringify(json.errors || json)}`);
  }
  return json.result?.[0]?.results || [];
}

async function checkUrlAccessible(url, method = 'HEAD', timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, signal: controller.signal });
    return { ok: res.ok, status: res.status, contentType: res.headers.get('content-type') || '' };
  } catch (err) {
    return { ok: false, status: 0, contentType: '', error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function loadCheckpoint() {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: CHECKPOINT_KEY }));
    const text = await res.Body.transformToString();
    return JSON.parse(text);
  } catch {
    return { processed: [], failed: [], lastEpisodeId: null, updatedAt: null };
  }
}

async function saveCheckpoint(state) {
  state.updatedAt = new Date().toISOString();
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: CHECKPOINT_KEY,
    Body: JSON.stringify(state, null, 2),
    ContentType: 'application/json',
  }));
}

async function preloadD1Banners() {
  console.log('📡 Preloading article banner metadata from Cloudflare D1...');
  const map = new Map();
  let offset = 0;
  const pageSize = 500;
  while (true) {
    const rows = await withRetry(() =>
      queryD1(`SELECT id, bannerR2Url, imageUrlLandscape FROM blogs LIMIT ${pageSize} OFFSET ${offset}`)
    );
    for (const r of rows) {
      map.set(r.id, r);
    }
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  console.log(`✅ Loaded ${map.size} articles from D1\n`);
  return map;
}

// ── Mode: Verify ───────────────────────────────────────────────────────────────
async function runVerify() {
  console.log('🔍 Running verification on Firestore episodes...\n');
  const snap = await db.collection('podcast_episodes').orderBy('publishedAt', 'desc').get();
  const episodes = snap.docs.map((d) => ({ docId: d.id, ...d.data() }));

  const withBanner = episodes.filter((e) => Boolean(e.bannerUrl));
  const withoutBanner = episodes.filter((e) => !e.bannerUrl);
  const withR2Dev = withBanner.filter((e) => e.bannerUrl.includes('.r2.dev'));

  console.log(`📊 Total episodes: ${episodes.length}`);
  console.log(`   With bannerUrl:    ${withBanner.length}`);
  console.log(`   Without bannerUrl: ${withoutBanner.length}`);
  console.log(`   Legacy .r2.dev:    ${withR2Dev.length}`);

  const sampleSize = Math.min(limitCount === Infinity ? 5 : limitCount, withBanner.length);
  console.log(`\n🧪 Testing /api/og endpoint on ${sampleSize} episodes...\n`);

  let passed = 0;
  for (const ep of withBanner.slice(0, sampleSize)) {
    const ogUrl = `${PODCAST_WEBSITE}/api/og?title=${encodeURIComponent(ep.title)}&description=${encodeURIComponent((ep.excerpt || '').slice(0, 120))}&category=${encodeURIComponent(ep.category || 'Spiritualitas')}&bannerR2Url=${encodeURIComponent(toProxyUrl(ep.bannerUrl))}&format=square&v=${encodeURIComponent(ep.articleId || ep.id)}`;
    const check = await checkUrlAccessible(ogUrl, 'HEAD', 10000);
    const isPng = check.contentType.includes('image/png');
    if (check.ok && isPng) {
      passed++;
      console.log(`  ✅ [${ep.id}] HTTP ${check.status} (${check.contentType}) — "${ep.title.slice(0, 45)}"`);
    } else {
      console.log(`  ❌ [${ep.id}] HTTP ${check.status} (${check.contentType || check.error}) — "${ep.title.slice(0, 45)}"`);
    }
  }

  console.log(`\n📋 Verify summary: ${passed}/${sampleSize} OG artwork endpoints returned HTTP 200 image/png`);
  if (withoutBanner.length > 0 || passed < sampleSize) {
    process.exitCode = 1;
  }
}

// ── Mode: Dry-Run / Migrate ────────────────────────────────────────────────────
async function runMigration() {
  console.log(`\n🚀 Starting episode artwork ${isDryRun ? 'DRY-RUN' : 'MIGRATION'}...`);
  if (limitCount !== Infinity) console.log(`   Limit: ${limitCount} episodes`);
  if (isResume) console.log('   Resume mode: ON');
  if (isForce) console.log('   Force mode: ON');

  const snap = await db.collection('podcast_episodes').orderBy('publishedAt', 'desc').get();
  const allEpisodes = snap.docs.map((d) => ({ docId: d.id, ...d.data() }));
  console.log(`📊 Total episodes in Firestore: ${allEpisodes.length}`);

  const state = isResume
    ? await loadCheckpoint()
    : { processed: [], failed: [], lastEpisodeId: null, updatedAt: null };

  const processedSet = new Set(state.processed || []);
  if (isResume) {
    console.log(`📌 Loaded checkpoint: ${processedSet.size} already processed, ${state.failed?.length || 0} previously failed`);
  }

  const d1Map = await preloadD1Banners();

  const candidates = allEpisodes.filter((ep) => {
    if (!isForce && ep.bannerUrl && !ep.bannerUrl.includes('.r2.dev')) return false;
    if (isResume && processedSet.has(ep.id)) return false;
    return true;
  });

  const targets = candidates.slice(0, limitCount);
  console.log(`🎯 Candidates to process: ${candidates.length} (running ${targets.length})\n`);

  let updated = 0;
  let skippedNoBanner = 0;
  let failed = 0;

  for (let i = 0; i < targets.length; i++) {
    const ep = targets[i];
    const prefix = `[${i + 1}/${targets.length}] ${ep.id}`;

    try {
      let rawBanner = '';
      if (ep.articleId && d1Map.has(ep.articleId)) {
        const row = d1Map.get(ep.articleId);
        rawBanner = row.imageUrlLandscape || row.bannerR2Url || '';
      } else if (ep.articleId) {
        const rows = await withRetry(() =>
          queryD1('SELECT bannerR2Url, imageUrlLandscape FROM blogs WHERE id = ? LIMIT 1', [ep.articleId])
        );
        if (rows[0]) {
          rawBanner = rows[0].imageUrlLandscape || rows[0].bannerR2Url || '';
        }
      }

      // Fallback to conventional article-banners path if D1 record lacks URL
      if (!rawBanner && ep.articleId) {
        rawBanner = `${PROXY_BASE}/article-banners/${ep.articleId}-landscape.webp`;
      }

      if (!rawBanner) {
        console.log(`  ⚠️  ${prefix}: no articleId/banner found — skipped`);
        skippedNoBanner++;
        continue;
      }

      const normalizedBanner = toProxyUrl(rawBanner);

      // Verify banner is accessible (HTTP 200)
      const head = await withRetry(() => checkUrlAccessible(normalizedBanner, 'HEAD', 6000), 2, 1000);
      if (!head.ok) {
        console.log(`  ⚠️  ${prefix}: banner unreachable (HTTP ${head.status}) ${normalizedBanner} — skipped`);
        skippedNoBanner++;
        state.failed.push({ id: ep.id, reason: `HTTP ${head.status} for ${normalizedBanner}` });
        continue;
      }

      if (isDryRun) {
        console.log(`  [DRY-RUN] ${prefix} → ${normalizedBanner}`);
        updated++;
      } else {
        await withRetry(() =>
          db.collection('podcast_episodes').doc(ep.docId).update({ bannerUrl: normalizedBanner })
        );
        console.log(`  ✅ ${prefix} → ${normalizedBanner}`);
        updated++;
        processedSet.add(ep.id);
        state.processed.push(ep.id);
        state.lastEpisodeId = ep.id;

        if (updated % 10 === 0) {
          await saveCheckpoint(state);
        }
      }
    } catch (err) {
      failed++;
      console.error(`  ❌ ${prefix} failed: ${err.message}`);
      state.failed.push({ id: ep.id, reason: err.message });
    }

    await sleep(200);
  }

  if (!isDryRun) {
    await saveCheckpoint(state);
  }

  console.log('\n────────────────────────────────────────────────');
  console.log(`📋 Summary (${isDryRun ? 'DRY-RUN' : 'MIGRATE'}):`);
  console.log(`   Updated:          ${updated}`);
  console.log(`   Skipped/NoBanner: ${skippedNoBanner}`);
  console.log(`   Failed:           ${failed}`);
  console.log('────────────────────────────────────────────────\n');
}

// ── Entry ──────────────────────────────────────────────────────────────────────
try {
  if (isVerify) {
    await runVerify();
  } else {
    await runMigration();
  }
  process.exit(0);
} catch (err) {
  console.error('💥 Fatal error:', err);
  process.exit(1);
}

