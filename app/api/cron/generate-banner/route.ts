/**
 * /api/cron/generate-banner
 *
 * Endpoint khusus untuk generate + upload banner AI ke R2 dan update D1.
 * Dipanggil secara fire-and-forget dari cron generate-blog setelah artikel tersimpan.
 * Berjalan terpisah dari cron utama sehingga tidak terkena timeout Worker.
 *
 * Method: GET atau POST
 * Query param: ?id=<articleId>&secret=<CRON_SECRET>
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

  const articleId = searchParams.get('id');
  if (!articleId) {
    return NextResponse.json({ error: 'Missing required param: id' }, { status: 400 });
  }

  // Ambil data artikel dari D1
  let article: { id: string; title: string; category: string; excerpt?: string } | null = null;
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

  console.log(`🎨 [generate-banner] Generating banner for article: "${article.title}" (${article.id})`);

  try {
    // Generate & upload banner ke R2
    const banners = await generateAndUploadArticleBanners(
      article.id,
      article.title,
      article.category || 'Spiritualitas',
      article.excerpt
    );

    if (!banners.imageUrlLandscape && !banners.imageUrlPortrait) {
      console.warn(`[generate-banner] No banner generated for article ${article.id}`);
      return NextResponse.json({
        success: false,
        message: 'Banner generation returned empty result (Pollinations may be down or rate-limited)',
        articleId,
      });
    }

    // Update D1 dengan URL banner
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
    console.error(`❌ [generate-banner] Failed for article ${article.id}:`, err.message);
    return NextResponse.json(
      { success: false, error: err.message, articleId },
      { status: 500 }
    );
  }
}

