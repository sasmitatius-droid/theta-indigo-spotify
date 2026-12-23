/**
 * /api/cron/generate-banner
 *
 * Endpoint untuk generate + upload banner AI ke R2 dan update D1.
 *
 * Mode 1 — Spesifik (dengan ?id=...):
 *   Langsung generate banner untuk artikel tertentu.
 *
 * Mode 2 — Scan Otomatis (tanpa ?id):
 *   Mencari 1 artikel paling baru yang belum punya banner, lalu generate.
 *   Cocok dipanggil dari cron-job.org setiap 15-20 menit.
 *   Setiap pemanggilan hanya proses 1 artikel agar tidak melebihi timeout Cloudflare Workers.
 *
 * Method: GET atau POST
 * Query param: ?secret=<CRON_SECRET> (wajib) dan opsional ?id=<articleId>
 */

import { NextResponse } from 'next/server';
import { executeD1, queryD1 } from '@/lib/cloudflare-db';
import { generateAndUploadArticleBanners } from '@/lib/banner-generator';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRequest(request);
}

export async function POST(request: Request) {
  return handleRequest(request);
}

async function handleRequest(request: Request) {
  const { searchParams } = new URL(request.url);

  // 🔐 Validate cron secret
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const provided = request.headers.get('x-cron-secret') || searchParams.get('secret');
    const authHeader = request.headers.get('authorization');
    const isBearer = authHeader === `Bearer ${cronSecret}`;
    const isHeader = provided === cronSecret;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const isFirebaseToken = bearerToken.length > 100 && bearerToken.split('.').length === 3;
    const host = request.headers.get('host') || '';
    const isLocal = host.includes('localhost') || host.includes('127.0.0.1');
    if (!isBearer && !isHeader && !isFirebaseToken && !isLocal) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  let articleId = searchParams.get('id') || null;
  const isManual = searchParams.get('manual') === 'true';

  // ─── Check if banner cron is enabled in D1 settings ─────────────────────────
  if (!articleId && !isManual) {
    try {
      const settingRows = await queryD1<{ value: string }>(
        'SELECT value FROM settings WHERE key = ?',
        ['cron_banner_enabled']
      );
      const parsed = settingRows[0]?.value ? JSON.parse(settingRows[0].value) : null;
      if (parsed && parsed.enabled === false) {
        return NextResponse.json({
          success: true,
          skipped: true,
          message: 'Cron banner AI dinonaktifkan (STOP) oleh admin.',
        });
      }
    } catch {
      // Non-critical: continue if settings table/row is unavailable
    }
  }

  // ─── Mode Scan Otomatis (tanpa ?id) ──────────────────────────────────────────
  if (!articleId) {
    console.log('[generate-banner] Scan mode: mencari artikel tanpa banner...');
    let scanRows: Array<{ id: string }> = [];
    try {
      scanRows = await queryD1<{ id: string }>(
        `SELECT id FROM blogs
         WHERE (bannerR2Url IS NULL OR bannerR2Url = '' OR imageUrlLandscape IS NULL OR imageUrlLandscape = '')
         AND (status = 'published' OR published = 1)
         ORDER BY createdAt DESC
         LIMIT 1`,
        []
      );
    } catch (err: any) {
      return NextResponse.json({ error: `D1 scan error: ${err.message}` }, { status: 500 });
    }

    if (scanRows.length === 0) {
      console.log('[generate-banner] ✅ Semua artikel sudah punya banner.');
      return NextResponse.json({
        success: true,
        skipped: true,
        message: 'Semua artikel sudah memiliki banner AI. Tidak ada yang perlu di-generate.',
      });
    }

    articleId = scanRows[0].id;
    console.log(`[generate-banner] Scan mode: akan generate banner untuk artikel ${articleId}`);
  }

  // ─── Ambil Data Artikel dari D1 ──────────────────────────────────────────────
  let article: { id: string; title: string; category: string; excerpt: string } | null = null;
  try {
    const rows = await queryD1<{ id: string; title: string; category: string; excerpt: string }>(
      `SELECT id, title, category, excerpt FROM blogs WHERE id = ? LIMIT 1`,
      [articleId]
    );
    article = rows[0] || null;
  } catch (err: any) {
    return NextResponse.json({ error: `D1 query error: ${err.message}` }, { status: 500 });
  }

  if (!article) {
    return NextResponse.json({ error: `Article not found: ${articleId}` }, { status: 404 });
  }

  console.log(`🎨 [generate-banner] Generating banner for: "${article.title}" (${article.id})`);

  // ─── Generate Banner ──────────────────────────────────────────────────────────
  try {
    const banners = await generateAndUploadArticleBanners(
      article.id,
      article.title,
      article.category || 'Spiritualitas',
      article.excerpt
    );

    if (!banners.imageUrlLandscape && !banners.imageUrlPortrait) {
      console.warn(`[generate-banner] No banner generated for article ${article.id}: ${banners.error || 'unknown'}`);
      return NextResponse.json({
        success: false,
        message: 'Banner generation returned empty result (Pollinations may be down or rate-limited). Cron berikutnya akan retry otomatis.',
        error: banners.error || null,
        articleId,
        retryOnNextCycle: true,
      });
    }

    // Update D1 dengan URL banner baru
    const landscapeUrl = banners.imageUrlLandscape;
    const portraitUrl = banners.imageUrlPortrait;
    const bannerR2Url = landscapeUrl || portraitUrl;

    await executeD1(
      `UPDATE blogs
       SET bannerR2Url = COALESCE(?, bannerR2Url),
           imageUrlLandscape = COALESCE(?, imageUrlLandscape),
           imageUrlPortrait = COALESCE(?, imageUrlPortrait)
       WHERE id = ?`,
      [bannerR2Url, landscapeUrl, portraitUrl, article.id]
    );

    console.log(`✅ [generate-banner] D1 updated for article ${article.id}: ${landscapeUrl}`);

    return NextResponse.json({
      success: true,
      articleId: article.id,
      title: article.title,
      imageUrlLandscape: landscapeUrl,
      imageUrlPortrait: portraitUrl,
      message: 'Banner AI berhasil di-generate dan disimpan ke R2 + D1.',
    });
  } catch (err: any) {
    const isRateLimit = err.message?.includes('POLLINATIONS_RATE_LIMITED');
    console.warn(`${isRateLimit ? '⏳' : '❌'} [generate-banner] ${isRateLimit ? 'Rate limited' : 'Failed'} for article ${article.id}:`, err.message);

    return NextResponse.json(
      {
        success: false,
        rateLimited: isRateLimit,
        error: err.message,
        articleId,
        retryOnNextCycle: true,
        message: isRateLimit
          ? 'Pollinations sedang rate-limited. Cron berikutnya (15-20 menit) akan retry otomatis.'
          : 'Banner generation gagal. Cron berikutnya akan retry.',
      },
      { status: isRateLimit ? 429 : 500 }
    );
  }
}


