#!/usr/bin/env ts-node
/**
 * run-podcast.ts
 * ──────────────────────────────────────────────────────────────────────────────
 * Main entry point for Theta Indigo Podcast automation.
 *
 * Pipeline:
 *  1. Rotate category (R2 state)
 *  2. Fetch latest article from Cloudflare D1 via REST API
 *  3. Convert article to MP3 (Microsoft Edge TTS, id-ID-ArdiNeural)
 *  4. Cleanup R2 episodes older than 24h
 *  5. Upload new MP3 to R2  (key: podcast/ep-{id}-{ts}.mp3)
 *  6. Save episode metadata to Firestore (permanent record)
 *  7. Build RSS XML from Firestore episodes → upload to R2 (podcast/feed.xml)
 *  8. Ensure cover art is in R2 (uploaded once, permanent)
 *  9. Telegram success / failure report
 *
 * Usage:
 *   npm run podcast          ← normal run
 *   npm run podcast:dry      ← dry-run (no uploads, no writes)
 */

import * as fs   from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { GetObjectCommand } from '@aws-sdk/client-s3';

// ── Load env (local dev uses .env.local, CI uses secrets injected as env vars) ─
const envFile = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envFile)) {
  const lines = fs.readFileSync(envFile, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
  console.log('📄 Loaded .env.local for local development');
}

import { getNextCategory, saveLastCategory } from '../src/category-rotator';
import { textToMp3, formatDuration }          from '../src/tts-service';
import {
  uploadMp3,
  uploadRssXml,
  uploadCoverArt,
  cleanupOldEpisodes,
  listExistingPodcastMp3Keys,
  objectExists,
  s3Client,
  R2_BUCKET,
  R2_PUBLIC_URL,
  downloadJson,
} from '../src/r2-client';
import { buildRssXml }                        from '../src/rss-builder';
import {
  saveEpisodeToFirestore,
  getRecentEpisodesFromFirestore,
  type PodcastEpisode,
} from '../src/firebase-client';
import { notifySuccess, notifyFailure }       from '../src/telegram-notify';

// ─── Types ─────────────────────────────────────────────────────────────────────

interface D1Row {
  id: string;
  title: string;
  excerpt: string | null;
  category: string;
  contentR2Path: string | null;
  bannerR2Url?: string | null;
  imageUrlLandscape?: string | null;
}

interface Article {
  id: string;
  title: string;
  excerpt: string;
  content: string;
  category: string;
  bannerUrl?: string;
}

// ─── Cloudflare D1 helper ──────────────────────────────────────────────────────

async function queryD1(sql: string, params: string[]): Promise<D1Row[]> {
  const accountId  = process.env.CLOUDFLARE_ACCOUNT_ID;
  const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const apiToken   = process.env.CLOUDFLARE_API_TOKEN;

  if (!accountId || !databaseId || !apiToken) {
    throw new Error(
      'Cloudflare D1 credentials missing. ' +
      'Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, CLOUDFLARE_API_TOKEN.'
    );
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
    const errText = await res.text();
    throw new Error(`D1 API error ${res.status}: ${errText.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    success: boolean;
    result: { results: D1Row[] }[];
    errors?: { message: string }[];
  };

  if (!json.success) {
    const msg = json.errors?.map((e) => e.message).join(', ') ?? 'Unknown D1 error';
    throw new Error(`D1 query failed: ${msg}`);
  }

  return json.result?.[0]?.results ?? [];
}

// ─── Article fetcher ───────────────────────────────────────────────────────────

async function fetchArticleContent(contentR2Path: string): Promise<string> {
  try {
    const res = await s3Client.send(
      new GetObjectCommand({ Bucket: R2_BUCKET, Key: contentR2Path })
    );
    const body = await res.Body?.transformToString();
    if (body) {
      const parsed = JSON.parse(body) as { content?: string };
      return parsed.content ?? '';
    }
  } catch (err) {
    console.warn('⚠️  Could not fetch article content from R2:', (err as Error).message);
  }
  return '';
}

async function fetchLatestArticle(): Promise<Article> {
  console.log('🔍 Searching D1 for the latest published article...');

  const rows = await queryD1(
    `SELECT id, title, excerpt, category, contentR2Path, bannerR2Url, imageUrlLandscape
     FROM blogs
     WHERE status = 'published' OR published = 1
     ORDER BY createdAt DESC
     LIMIT 1`,
    []
  );

  if (rows.length === 0) {
    throw new Error('No published articles found in the D1 database.');
  }

  const row = rows[0];
  console.log(`📝 Found latest article: "${row.title}" (ID: ${row.id}, Category: ${row.category})`);

  // Fetch full HTML content from R2 storage
  const content = row.contentR2Path
    ? await fetchArticleContent(row.contentR2Path)
    : (row.excerpt ?? '');

  return {
    id: row.id,
    title: row.title,
    excerpt: row.excerpt ?? '',
    content: content || (row.excerpt ?? row.title),
    category: row.category,
    bannerUrl: row.imageUrlLandscape || row.bannerR2Url || undefined,
  };
}

// ─── Cover art ─────────────────────────────────────────────────────────────────

async function ensureCoverArt(): Promise<string> {
  const coverKey = 'podcast/cover.png';
  const coverUrl = `${R2_PUBLIC_URL}/${coverKey}`;

  // Check if already exists in R2
  if (await objectExists(coverKey)) {
    console.log(`✅ Cover art already in R2: ${coverUrl}`);
    return coverUrl;
  }

  // Look for local asset in repo
  const candidates = [
    path.resolve(__dirname, '../assets/logo-indigo-sp.png'),
    path.resolve(__dirname, '../assets/cover.png'),
    path.resolve(process.cwd(), 'assets/logo-indigo-sp.png'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const buffer = fs.readFileSync(candidate);
      await uploadCoverArt(buffer);
      console.log(`✅ Cover art uploaded to R2 from: ${candidate}`);
      return coverUrl;
    }
  }

  console.warn('⚠️  Cover art not found locally — using URL as-is (may 404 on first Spotify crawl).');
  return coverUrl;
}

// ─── Main ──────────────────────────────────────────────────────────────────────

async function isPodcastCronEnabled(): Promise<boolean> {
  try {
    const accountId  = process.env.CLOUDFLARE_ACCOUNT_ID;
    const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
    const apiToken   = process.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !databaseId || !apiToken) return true;

    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sql: 'SELECT value FROM settings WHERE key = ? LIMIT 1',
        params: ['cron_podcast_enabled'],
      }),
    });
    if (!res.ok) return true;
    const json = (await res.json()) as { result?: { results?: Array<{ value?: string }> }[] };
    const rawVal = json.result?.[0]?.results?.[0]?.value;
    if (!rawVal) return true;
    const parsed = JSON.parse(rawVal) as { enabled?: boolean };
    return parsed.enabled !== false;
  } catch {
    return true;
  }
}

async function main(): Promise<void> {
  const isDryRun = process.argv.includes('--dry-run');
  const isForce  = process.argv.includes('--force');

  const banner = isDryRun ? ' (DRY RUN — no uploads)' : '';
  console.log(`\n🎙️  Theta Indigo Podcast Generator${banner}`);
  console.log(`⏰  Start: ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`);
  console.log('─'.repeat(60));

  if (!isDryRun && !isForce) {
    const enabled = await isPodcastCronEnabled();
    if (!enabled) {
      console.log('⏸️  Cron Podcast dinonaktifkan (STOP) oleh admin di Dashboard. Melewati eksekusi.');
      return;
    }
  }

  let selectedCategory = 'Spiritualitas';

  try {
    // ── Step 1 & 2: Fetch latest article from D1 ─────────────────────────
    console.log('\n📥 Step 1 — Fetching latest published article from Cloudflare D1...');
    const article = await fetchLatestArticle();
    selectedCategory = article.category;
    console.log(`📂 Article Category: "${selectedCategory}"`);

    // ── Step 3: Text → MP3 ────────────────────────────────────────────────────
    console.log('\n🔊 Step 3 — Generating audio (Edge TTS)...');
    const { buffer, durationSec, script } = await textToMp3(
      article.title,
      article.excerpt,
      article.content
    );
    const durationFormatted = formatDuration(durationSec);

    if (isDryRun) {
      console.log('\n🔵 DRY RUN complete. Skipping all writes.');
      console.log(`   Title    : ${article.title}`);
      console.log(`   Category : ${article.category}`);
      console.log(`   Duration : ~${durationFormatted}`);
      console.log(`   MP3 size : ${Math.round(buffer.length / 1024)} KB`);
      console.log('\nScript preview (first 400 chars):\n');
      console.log(script.slice(0, 400) + '...\n');
      return;
    }

    // ── Step 4: Cleanup old episodes ──────────────────────────────────────────
    console.log('\n🗑️  Step 4 — Cleaning up expired R2 episodes (>24h)...');
    const deleted = await cleanupOldEpisodes();
    console.log(
      deleted.length > 0
        ? `   Deleted ${deleted.length} expired episode(s).`
        : '   No expired episodes found.'
    );

    // ── Step 5: Upload MP3 ────────────────────────────────────────────────────
    const episodeId = crypto.randomUUID();
    const timestamp = Date.now();
    const mp3Key    = `podcast/ep-${article.id}-${timestamp}.mp3`;

    console.log(`\n☁️  Step 5 — Uploading MP3 to R2...`);
    console.log(`   Key: ${mp3Key}`);
    const mp3Url = await uploadMp3(mp3Key, buffer);
    console.log(`   ✅ URL: ${mp3Url}`);

    // Verify uploaded MP3 is publicly accessible (with Spotify User-Agent)
    let mp3Verified = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const headRes = await fetch(mp3Url, {
          method: 'HEAD',
          headers: { 'User-Agent': 'Spotify/1.0' },
        });
        if (headRes.ok) {
          mp3Verified = true;
          console.log(`   ✅ MP3 verified public (HTTP ${headRes.status}, len=${headRes.headers.get('content-length')})`);
          break;
        }
        console.warn(`   ⚠️  MP3 verify attempt ${attempt} returned HTTP ${headRes.status}`);
      } catch (verifyErr) {
        console.warn(`   ⚠️  MP3 verify attempt ${attempt} error:`, (verifyErr as Error).message);
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
    if (!mp3Verified) {
      throw new Error(`Uploaded MP3 failed public verification: ${mp3Url}`);
    }

    // ── Step 6: Cover art ─────────────────────────────────────────────────────
    console.log('\n🖼️  Step 6 — Ensuring cover art in R2...');
    await ensureCoverArt();

    // ── Step 7: Save to Firestore ─────────────────────────────────────────────
    const now       = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const episode: PodcastEpisode = {
      id:            episodeId,
      title:         article.title,
      category:      selectedCategory,
      excerpt:       article.excerpt || article.title,
      mp3Key,
      mp3Url,
      durationSec,
      fileSizeBytes: buffer.length,
      publishedAt:   now.toISOString(),
      expiresAt:     expiresAt.toISOString(),
      articleId:     article.id,
      ...(article.bannerUrl ? { bannerUrl: article.bannerUrl } : {}),
    };

    console.log('\n💾 Step 7 — Saving episode to Firestore...');
    await saveEpisodeToFirestore(episode);

    // ── Step 8: Build, upload & validate RSS ──────────────────────────────────
    console.log('\n📡 Step 8 — Building RSS feed from Firestore...');
    const [allEpisodes, existingMp3Keys] = await Promise.all([
      getRecentEpisodesFromFirestore(500),
      listExistingPodcastMp3Keys(),
    ]);
    const recentEpisodes = allEpisodes.filter((ep) => {
      const key = ep.mp3Key || (ep.mp3Url?.includes('/podcast/') ? `podcast/${ep.mp3Url.split('/podcast/')[1]}` : '');
      return key ? existingMp3Keys.has(key) : false;
    });
    const skippedMissingMp3 = allEpisodes.length - recentEpisodes.length;
    console.log(`   Including ${recentEpisodes.length} episode(s) in feed (filtered ${skippedMissingMp3} missing MP3 in R2).`);

    const rssXml = buildRssXml(recentEpisodes);
    let feedUrl = '';
    let rssValidated = false;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        feedUrl = await uploadRssXml(rssXml);
        console.log(`   ✅ RSS uploaded (attempt ${attempt}): ${feedUrl}`);

        const rssRes = await fetch(`${feedUrl}?_v=${Date.now()}`, {
          headers: { 'User-Agent': 'Spotify/1.0' },
          cache: 'no-store',
        });
        const liveXml = await rssRes.text();
        const expectedGuid = `theta-indigo-ep-${episodeId}`;
        const guidMatches = liveXml.match(/<guid[^>]*>([^<]+)<\/guid>/g) || [];
        const uniqueGuids = new Set(guidMatches);

        if (
          rssRes.ok &&
          liveXml.includes('</rss>') &&
          liveXml.includes(expectedGuid) &&
          liveXml.includes(mp3Url) &&
          guidMatches.length === uniqueGuids.size
        ) {
          rssValidated = true;
          console.log(`   ✅ RSS validated: HTTP ${rssRes.status}, ${guidMatches.length} unique GUIDs, new episode present.`);
          break;
        }
        console.warn(`   ⚠️  RSS validation attempt ${attempt} failed (status=${rssRes.status}, hasGuid=${liveXml.includes(expectedGuid)}, hasMp3=${liveXml.includes(mp3Url)})`);
      } catch (rssErr) {
        console.warn(`   ⚠️  RSS upload/verify attempt ${attempt} error:`, (rssErr as Error).message);
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
    }

    if (!rssValidated) {
      throw new Error(`RSS feed failed validation after 3 attempts: ${feedUrl || 'upload failed'}`);
    }

    // ── Step 9: Save category rotation state ──────────────────────────────────
    await saveLastCategory(selectedCategory);

    // ── Step 10: Telegram report (pipeline status + pending Spotify sync) ─────
    console.log('\n📲 Step 10 — Sending Telegram report...');
    const rotState = await downloadJson<{ runCount?: number }>('podcast/rotation-state.json');
    await notifySuccess({
      episodeTitle:      article.title,
      category:          selectedCategory,
      durationFormatted,
      mp3SizeKb:         Math.round(buffer.length / 1024),
      episodeId,
      runCount:          rotState?.runCount,
      statuses: {
        audioGenerated:     true,
        mp3UploadedToR2:    mp3Verified,
        rssUpdated:         true,
        rssValidated,
        spotifySyncPending: true,
      },
    });

    // ── Done ──────────────────────────────────────────────────────────────────
    console.log('\n' + '═'.repeat(60));
    console.log('✨  SUCCESS!');
    console.log(`   Episode  : "${article.title}"`);
    console.log(`   Category : ${selectedCategory}`);
    console.log(`   Duration : ${durationFormatted}`);
    console.log(`   RSS Feed : ${feedUrl}`);
    console.log('═'.repeat(60) + '\n');

  } catch (error: unknown) {
    const err = error as Error;
    console.error('\n' + '═'.repeat(60));
    console.error('❌  FATAL ERROR:', err.message);
    console.error('═'.repeat(60) + '\n');

    // Telegram failure notification
    try {
      await notifyFailure(err.message ?? String(error), selectedCategory);
    } catch (tgErr) {
      console.error('Also failed to send Telegram error report:', (tgErr as Error).message);
    }

    process.exit(1);
  }
}

main();
