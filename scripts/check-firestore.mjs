#!/usr/bin/env node
/**
 * check-firestore.mjs
 * Quick audit: list recent podcast episodes from Firestore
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

// ── Init Firebase ──────────────────────────────────────────────────────────────
const require = createRequire(import.meta.url);
const admin = require('firebase-admin');

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) {
  console.error('❌ FIREBASE_SERVICE_ACCOUNT_JSON not set');
  process.exit(1);
}

let serviceAccount;
try {
  serviceAccount = JSON.parse(raw);
} catch (e) {
  console.error('❌ Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:', e.message);
  process.exit(1);
}

admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
const db = admin.firestore();

// ── Query episodes ─────────────────────────────────────────────────────────────
const snap = await db.collection('podcast_episodes')
  .orderBy('publishedAt', 'desc')
  .limit(10)
  .get();

console.log(`\n📊 Total recent episodes in Firestore: ${snap.size}\n`);

if (snap.size === 0) {
  console.log('⚠️  NO episodes found in Firestore! This is the problem.');
} else {
  snap.docs.forEach((doc, i) => {
    const ep = doc.data();
    console.log(`${i + 1}. "${ep.title}"`);
    console.log(`   ID: ${ep.id}`);
    console.log(`   Article: ${ep.articleId}`);
    console.log(`   Published: ${ep.publishedAt}`);
    console.log(`   MP3: ${ep.mp3Url?.slice(0, 60)}...`);
    console.log(`   Banner: ${ep.bannerUrl || 'none'}`);
    console.log('');
  });
}

process.exit(0);
