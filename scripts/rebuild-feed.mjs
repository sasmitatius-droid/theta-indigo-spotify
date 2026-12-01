#!/usr/bin/env node
/**
 * rebuild-feed.mjs
 * Rebuild podcast/feed.xml from Firestore with correct proxy URLs
 * Run: node scripts/rebuild-feed.mjs
 */

import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';

// ── Load .env.local FIRST ──────────────────────────────────────────────────────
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
  console.log('📄 Loaded .env.local');
}

const require = createRequire(import.meta.url);
const admin = require('firebase-admin');
const { S3Client, PutObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');

// ── Constants ──────────────────────────────────────────────────────────────────
const PODCAST_WEBSITE = 'https://www.indigoblueprint.my.id';
const PROXY_BASE = `${PODCAST_WEBSITE}/api/r2`;
const COVER_URL = `${PROXY_BASE}/podcast/cover.png`;
const FEED_URL  = `${PROXY_BASE}/podcast/feed.xml`;

// ── Init Firebase ──────────────────────────────────────────────────────────────
const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) { console.error('❌ FIREBASE_SERVICE_ACCOUNT_JSON not set'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) });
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
const BUCKET = process.env.R2_BUCKET_NAME || 'theta-indigo';

// ── Helpers ────────────────────────────────────────────────────────────────────
function xmlEscape(str) {
  return (str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toRfc2822(iso) {
  return new Date(iso).toUTCString();
}

function formatDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  return `${m}:${String(s).padStart(2,'0')}`;
}

/** Convert any .r2.dev URL to our proxy URL */
function toProxyUrl(url) {
  if (!url) return '';
  if (url.includes('.r2.dev/')) {
    const key = url.split('.r2.dev/')[1];
    return `${PROXY_BASE}/${key}`;
  }
  if (url.startsWith('/api/r2/')) {
    return `${PODCAST_WEBSITE}${url}`;
  }
  return url;
}

function buildItem(ep) {
  const safeMp3Url = toProxyUrl(ep.mp3Url);
  
  // Per-episode image: use article banner via /api/og if available
  const rawBanner = ep.bannerUrl || 
    (ep.articleId ? `${PROXY_BASE}/article-banners/${ep.articleId}-landscape.webp` : '');
  
  const episodeImageUrl = rawBanner
    ? `https://wsrv.nl/?url=${encodeURIComponent(toProxyUrl(rawBanner))}&w=1400&h=1400&fit=cover&a=attention&output=jpg&q=85`
    : COVER_URL;

  return `
    <item>
      <title>${xmlEscape(ep.title)}</title>
      <description>${xmlEscape(ep.excerpt || ep.title)}</description>
      <itunes:summary>${xmlEscape(ep.excerpt || ep.title)}</itunes:summary>
      <itunes:author>Theta Indigo</itunes:author>
      <enclosure
        url="${xmlEscape(safeMp3Url)}"
        length="${ep.fileSizeBytes}"
        type="audio/mpeg"/>
      <guid isPermaLink="false">theta-indigo-ep-${xmlEscape(ep.id)}</guid>
      <pubDate>${toRfc2822(ep.publishedAt)}</pubDate>
      <itunes:duration>${formatDuration(ep.durationSec)}</itunes:duration>
      <itunes:explicit>false</itunes:explicit>
      <itunes:episodeType>full</itunes:episodeType>
      <itunes:subtitle>${xmlEscape(ep.category)}</itunes:subtitle>
      <itunes:image href="${xmlEscape(episodeImageUrl)}"/>
    </item>`;
}

// ── Main ───────────────────────────────────────────────────────────────────────
console.log('\n🔄 Rebuilding podcast/feed.xml with correct proxy URLs...\n');

// Optional --limit N flag
const limitIdx = process.argv.indexOf('--limit');
const feedLimit = limitIdx !== -1 && process.argv[limitIdx + 1]
  ? parseInt(process.argv[limitIdx + 1], 10)
  : 500;

// Get episodes from Firestore — ordered newest first
const snap = await db.collection('podcast_episodes')
  .orderBy('publishedAt', 'desc')
  .limit(feedLimit)
  .get();

// List existing MP3 keys in R2 so 404 episodes are never included in feed.xml
const existingMp3Keys = new Set();
let continuationToken;
do {
  const r2Res = await s3.send(new ListObjectsV2Command({
    Bucket: BUCKET,
    Prefix: 'podcast/ep-',
    ContinuationToken: continuationToken,
  }));
  for (const obj of r2Res.Contents ?? []) {
    if (obj.Key) existingMp3Keys.add(obj.Key);
  }
  continuationToken = r2Res.IsTruncated ? r2Res.NextContinuationToken : undefined;
} while (continuationToken);

const allEpisodes = snap.docs.map(d => d.data());
const episodes = allEpisodes.filter(ep => {
  const key = ep.mp3Key || (ep.mp3Url?.includes('/podcast/') ? `podcast/${ep.mp3Url.split('/podcast/')[1]}` : '');
  return key ? existingMp3Keys.has(key) : false;
});
console.log(`📊 Found ${allEpisodes.length} episodes in Firestore (${episodes.length} with valid MP3 in R2, filtered ${allEpisodes.length - episodes.length} missing MP3)`);

if (episodes.length === 0) {
  console.error('❌ No episodes found in Firestore!');
  process.exit(1);
}

// Show first few
episodes.slice(0, 5).forEach((ep, i) => {
  console.log(`  ${i+1}. "${ep.title}" — ${ep.publishedAt}`);
  console.log(`     MP3: ${toProxyUrl(ep.mp3Url)}`);
});

// Build XML
const now = new Date().toUTCString();
const itemsXml = episodes.map(buildItem).join('');

const feedXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <!-- ── Channel metadata ── -->
    <title>Theta Indigo Podcast</title>
    <link>${PODCAST_WEBSITE}</link>
    <language>id</language>
    <description>Wawasan spiritual mendalam tentang numerologi, Human Design, astrologi, kearifan lokal Jawa, Bazi, Chakra &amp; Aura, dan perjalanan jiwa. Dipersembahkan oleh Theta Indigo Blueprint — panduan jiwa modern.</description>
    <lastBuildDate>${now}</lastBuildDate>
    <copyright>© ${new Date().getFullYear()} Theta Indigo</copyright>

    <!-- Self-referencing atom link (best practice) -->
    <atom:link href="${FEED_URL}" rel="self" type="application/rss+xml"/>

    <!-- ── iTunes / Spotify metadata ── -->
    <itunes:author>Theta Indigo</itunes:author>
    <itunes:summary>Wawasan spiritual mendalam tentang numerologi, Human Design, astrologi, kearifan lokal Jawa, Bazi, Chakra &amp; Aura, dan perjalanan jiwa. Dipersembahkan oleh Theta Indigo Blueprint — panduan jiwa modern.</itunes:summary>
    <itunes:owner>
      <itunes:name>Theta Indigo</itunes:name>
      <itunes:email>sasmitatius@gmail.com</itunes:email>
    </itunes:owner>
    <itunes:image href="${COVER_URL}"/>
    <image>
      <url>${COVER_URL}</url>
      <title>Theta Indigo Podcast</title>
      <link>${PODCAST_WEBSITE}</link>
    </image>
    <itunes:category text="Religion &amp; Spirituality">
      <itunes:category text="Spirituality"/>
    </itunes:category>
    <itunes:explicit>false</itunes:explicit>
    <itunes:type>episodic</itunes:type>
${itemsXml}
  </channel>
</rss>`;

// Verify no .r2.dev left in feed
const r2devCount = (feedXml.match(/r2\.dev/g) || []).length;
const proxyCount = (feedXml.match(/indigoblueprint\.my\.id\/api\/r2/g) || []).length;
console.log(`\n✅ Feed built: ${episodes.length} items, ${Math.round(feedXml.length/1024)}KB`);
console.log(`   .r2.dev occurrences: ${r2devCount} (should be 0!)`);
console.log(`   /api/r2/ occurrences: ${proxyCount}`);

if (r2devCount > 0) {
  console.error('❌ Still has .r2.dev URLs! Check toProxyUrl() logic.');
  process.exit(1);
}

// Upload to R2
console.log('\n☁️  Uploading to R2: podcast/feed.xml ...');
await s3.send(new PutObjectCommand({
  Bucket: BUCKET,
  Key: 'podcast/feed.xml',
  Body: Buffer.from(feedXml, 'utf-8'),
  ContentType: 'application/rss+xml; charset=utf-8',
  CacheControl: 'no-cache, no-store, must-revalidate',
}));

console.log(`✅ Uploaded! Feed URL: ${FEED_URL}`);
console.log('\n🎉 Done! Spotify should pick up the new feed within 1-24 hours.');
process.exit(0);

