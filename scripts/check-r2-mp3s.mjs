#!/usr/bin/env node
/**
 * check-r2-mp3s.mjs
 * Check if podcast MP3 files are accessible via /api/r2/ proxy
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
}

const require = createRequire(import.meta.url);
const { S3Client, ListObjectsV2Command, HeadObjectCommand } = require('@aws-sdk/client-s3');

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretKey = process.env.R2_SECRET_ACCESS_KEY;
const bucketName = process.env.R2_BUCKET_NAME || 'theta-indigo';

console.log('R2_ACCOUNT_ID:', accountId);
console.log('R2_BUCKET_NAME:', bucketName);

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId, secretAccessKey: secretKey },
});

// List podcast objects
const res = await s3.send(new ListObjectsV2Command({
  Bucket: bucketName,
  Prefix: 'podcast/',
}));

const objects = res.Contents || [];
console.log(`\n📦 Objects in R2 under podcast/: ${objects.length}\n`);

for (const obj of objects.slice(0, 20)) {
  const ageHours = Math.round((Date.now() - obj.LastModified.getTime()) / 3600000);
  console.log(`  ${obj.Key} (${Math.round(obj.Size/1024)}KB, ${ageHours}h ago)`);
}

process.exit(0);
