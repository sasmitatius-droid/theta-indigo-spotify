import { ImageResponse } from 'next/og';
import { NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { saveToR2Buffer, s3Client, R2_BUCKET_NAME } from '@/lib/r2-client';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { generateImagePrompt } from '@/lib/banner-generator';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Category accent colors (for colored pill badge only)
const CATEGORY_COLORS: Record<string, string> = {
  bazi: '#4F46E5',
  numerologi: '#7C3AED',
  chakra: '#0D9488',
  aura: '#DB2777',
  spiritual: '#9333EA',
  fengshui: '#B45309',
  default: '#4F46E5',
};

function getCategoryColor(category: string): string {
  const key = category.toLowerCase();
  for (const [k, v] of Object.entries(CATEGORY_COLORS)) {
    if (key.includes(k)) return v;
  }
  return CATEGORY_COLORS.default;
}

function getLogoBase64(): string {
  try {
    const logoPath = path.join(process.cwd(), 'public', 'logo-indigo.png');
    if (fs.existsSync(logoPath)) {
      const logoBuf = fs.readFileSync(logoPath);
      return `data:image/png;base64,${logoBuf.toString('base64')}`;
    }
  } catch (err) {
    console.warn('Failed to load logo-indigo.png:', err);
  }
  return '';
}

async function getCachedPngFromR2(key: string): Promise<Buffer | null> {
  try {
    const res = await s3Client.send(
      new GetObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: key,
      })
    );
    const byteArray = await res.Body?.transformToByteArray();
    return byteArray ? Buffer.from(byteArray) : null;
  } catch {
    return null;
  }
}

async function fetchImageAsBase64(imageUrl: string, timeoutMs = 8000): Promise<string> {
  if (!imageUrl) return '';
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(imageUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; IndigoBot/1.0)',
        'Accept': 'image/webp,image/png,image/jpeg,image/*',
      },
      cache: 'no-store',
    });
    clearTimeout(timeout);
    if (res.ok) {
      const mime = res.headers.get('content-type') || 'image/webp';
      const rawBuf = Buffer.from(await res.arrayBuffer());
      try {
        const pngBuf = await sharp(rawBuf).png().toBuffer();
        return `data:image/png;base64,${pngBuf.toString('base64')}`;
      } catch {
        return `data:${mime};base64,${rawBuf.toString('base64')}`;
      }
    }
    console.warn(`[OG Route] Image fetch returned ${res.status}: ${imageUrl.slice(0, 100)}`);
  } catch (err) {
    console.warn('[OG Route] Failed to load image:', (err as Error).message?.slice(0, 100));
  }
  return '';
}

async function getBgImageBase64(bannerR2Url: string, category: string, title: string, description: string, isVertical: boolean): Promise<string> {
  // 1. Try R2 direct S3 SDK fetch first (fastest, no network CORS or r2.dev domain issues)
  if (bannerR2Url) {
    let r2Key = '';
    const cleanUrl = decodeURIComponent(bannerR2Url);
    if (cleanUrl.includes('.r2.dev/')) {
      r2Key = cleanUrl.split('.r2.dev/')[1].split('?')[0];
    } else if (cleanUrl.includes('/api/r2/')) {
      r2Key = cleanUrl.split('/api/r2/')[1].split('?')[0];
    } else if (cleanUrl.startsWith('article-banners/') || cleanUrl.startsWith('og-banners/')) {
      r2Key = cleanUrl.split('?')[0];
    }

    if (r2Key) {
      try {
        const buf = await getCachedPngFromR2(r2Key);
        if (buf) {
          // Satori / @vercel/og requires PNG images; convert any format (WebP, JPEG, etc) to PNG
          try {
            const pngBuf = await sharp(buf).png().toBuffer();
            return `data:image/png;base64,${pngBuf.toString('base64')}`;
          } catch {
            return `data:image/png;base64,${buf.toString('base64')}`;
          }
        }
      } catch (err) {
        console.warn('[OG Route] Direct R2 fetch error:', (err as Error).message);
      }
    }

    // If bannerR2Url is a relative URL like /api/r2/..., make it absolute for fetch fallback
    let fullFetchUrl = cleanUrl;
    if (cleanUrl.startsWith('/')) {
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.indigoblueprint.my.id';
      fullFetchUrl = `${baseUrl.replace(/\/$/, '')}${cleanUrl}`;
    }

    const result = await fetchImageAsBase64(fullFetchUrl, 8000);
    if (result) return result;
    console.warn('[OG Route] R2 image failed, falling back to Pollinations AI...');
  }

  // 2. Fallback: generate via Pollinations AI using dynamic topic prompt generator
  const titleSeed = Math.abs((title + category).split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)) % 999983;
  const prompt = generateImagePrompt({ title, category, excerpt: description }, isVertical);
  const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${isVertical ? 1080 : 1200}&height=${isVertical ? 1920 : 630}&model=flux&nologo=true&seed=${titleSeed}`;

  // Pollinations may be slow, allow 18s
  const result = await fetchImageAsBase64(pollinationsUrl, 18000);
  return result;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const title = (searchParams.get('title') || 'Wawasan Spiritual').slice(0, 120);
    const description = (searchParams.get('description') || 'Menelusuri cetak biru energi, chakra, dan takdir jiwa.').slice(0, 200);
    const category = (searchParams.get('category') || 'Spiritualitas').slice(0, 40);
    const bannerR2Url =
      searchParams.get('bannerR2Url') ||
      searchParams.get('imageUrlPortrait') ||
      searchParams.get('imageUrlLandscape') ||
      searchParams.get('bgUrl') ||
      '';
    const isVertical = searchParams.get('format') === 'vertical' || searchParams.get('format') === 'tiktok';

    const displayTitle = title.length > 90 ? title.slice(0, 87) + '…' : title;
    const displayDesc = description.length > 140 ? description.slice(0, 137) + '…' : description;
    const accentColor = getCategoryColor(category);

    // Cache key for R2
    const cacheHash = crypto
      .createHash('md5')
      .update(`${title}-${description}-${category}-${bannerR2Url || 'noimg'}-${isVertical ? 'vert' : 'horiz'}-v16-fb-fix`)
      .digest('hex');
    const r2Key = `og-banners/${cacheHash}.png`;

    // 1. Check if PNG is already cached in Cloudflare R2
    const cachedPng = await getCachedPngFromR2(r2Key);
    if (cachedPng) {
      return new Response(new Uint8Array(cachedPng), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(cachedPng.length),
          // Use 1-day TTL without immutable so Facebook/LinkedIn can re-crawl and refresh the image.
          // WhatsApp always re-fetches so this doesn't affect WhatsApp.
          'Cache-Control': 'public, max-age=86400, s-maxage=86400',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // 2. Fetch assets
    const logoBase64 = getLogoBase64();
    // Only fetch article background image if bannerR2Url is provided.
    // When empty, skip Pollinations AI entirely (it takes 10-18s and causes
    // WhatsApp/Telegram timeout). The layout renders fine without a right-side image.
    const bgImageBase64 = bannerR2Url
      ? await getBgImageBase64(bannerR2Url, category, title, description, isVertical)
      : '';

    const width = isVertical ? 1080 : 1200;
    const height = isVertical ? 1920 : 630;

    // ─────────────────────────────────────────────────────────────────────
    // VERTICAL (TikTok 9:16) LAYOUT
    // 62% Top: Image Area (NO overlay, NO dark bg, NO text on top)
    // 38% Bottom: Pure White Content Panel (#FFFFFF, text #111827 & #374151)
    // ─────────────────────────────────────────────────────────────────────
    if (isVertical) {
      const imageAreaHeight = Math.round(height * 0.62);
      const textAreaHeight = height - imageAreaHeight;

      const imageResponse = new ImageResponse(
        <div
          style={{
            width: `${width}px`,
            height: `${height}px`,
            display: 'flex',
            flexDirection: 'column',
            background: '#FFFFFF',
            fontFamily: 'sans-serif',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {/* Image area — top 62%, full width, NO overlay */}
          {bgImageBase64 ? (
            <img
              src={bgImageBase64}
              alt="Article Visual"
              style={{
                width: `${width}px`,
                height: `${imageAreaHeight}px`,
                objectFit: 'cover',
                objectPosition: 'center',
                flexShrink: 0,
                display: 'flex',
              }}
            />
          ) : (
            <div
              style={{
                width: `${width}px`,
                height: `${imageAreaHeight}px`,
                background: `linear-gradient(135deg, ${accentColor}18 0%, ${accentColor}05 100%)`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: '96px', display: 'flex' }}>✨</span>
            </div>
          )}

          {/* Bottom Content Panel — pure white background (#FFFFFF) */}
          <div
            style={{
              width: `${width}px`,
              height: `${textAreaHeight}px`,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: '48px 64px 44px 64px',
              background: '#FFFFFF',
              flexShrink: 0,
            }}
          >
            {/* Top row: Category Badge */}
            <div
              style={{
                display: 'flex',
                alignSelf: 'flex-start',
                fontSize: '18px',
                fontWeight: '700',
                color: '#FFFFFF',
                background: accentColor,
                padding: '8px 24px',
                borderRadius: '999px',
                letterSpacing: '1px',
                textTransform: 'uppercase',
              }}
            >
              {category}
            </div>

            {/* Middle: Title (#111827, font-weight 700) & Excerpt (#374151) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '16px',
                flex: 1,
                justifyContent: 'center',
                padding: '16px 0',
              }}
            >
              {/* Title */}
              <div
                style={{
                  display: 'flex',
                  fontSize:
                    displayTitle.length <= 40
                      ? '48px'
                      : displayTitle.length <= 70
                      ? '40px'
                      : '34px',
                  fontWeight: '700',
                  color: '#111827',
                  lineHeight: '1.25',
                  letterSpacing: '-0.5px',
                }}
              >
                {displayTitle}
              </div>

              {/* Excerpt */}
              <div
                style={{
                  display: 'flex',
                  fontSize: '23px',
                  fontWeight: '400',
                  color: '#374151',
                  lineHeight: '1.5',
                }}
              >
                {displayDesc}
              </div>
            </div>

            {/* Bottom branding: THETA INDIGO */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                borderTop: '2px solid #F3F4F6',
                paddingTop: '24px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                {logoBase64 ? (
                  <img
                    src={logoBase64}
                    alt="Theta Indigo"
                    style={{
                      width: '48px',
                      height: '48px',
                      borderRadius: '50%',
                      objectFit: 'cover',
                      border: '1.5px solid #E5E7EB',
                      display: 'flex',
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: '48px',
                      height: '48px',
                      borderRadius: '50%',
                      background: accentColor,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '22px',
                    }}
                  >
                    ✨
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                  <div
                    style={{
                      fontSize: '20px',
                      fontWeight: '800',
                      color: '#111827',
                      letterSpacing: '1.5px',
                      textTransform: 'uppercase',
                    }}
                  >
                    THETA INDIGO
                  </div>
                  <div style={{ fontSize: '13px', color: '#6B7280', fontWeight: '500' }}>
                    indigoblueprint.my.id
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  fontSize: '16px',
                  fontWeight: '700',
                  color: '#FFFFFF',
                  background: accentColor,
                  padding: '12px 24px',
                  borderRadius: '999px',
                }}
              >
                Baca Artikel →
              </div>
            </div>
          </div>
        </div>,
        { width, height }
      );

      const pngArrayBuffer = await imageResponse.arrayBuffer();
      const pngBuffer = Buffer.from(pngArrayBuffer);

      saveToR2Buffer(r2Key, pngBuffer, 'image/png').catch((err) => {
        console.warn('Saving OG image to R2 failed:', err);
      });

      return new Response(new Uint8Array(pngBuffer), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(pngBuffer.length),
          'Cache-Control': 'public, max-age=86400, s-maxage=86400',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // ─────────────────────────────────────────────────────────────────────
    // LANDSCAPE (OG 1200×630) LAYOUT
    // White background, image on right half, text on left half
    // ─────────────────────────────────────────────────────────────────────
    const imageResponse = new ImageResponse(
      <div
        style={{
          width: `${width}px`,
          height: `${height}px`,
          display: 'flex',
          flexDirection: 'row',
          background: '#FFFFFF',
          fontFamily: 'sans-serif',
          overflow: 'hidden',
        }}
      >
        {/* Left panel — white, text content */}
        <div
          style={{
            width: bgImageBase64 ? '580px' : `${width}px`,
            height: `${height}px`,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '44px 52px',
            background: '#FFFFFF',
            flexShrink: 0,
          }}
        >
          {/* Top: Logo + brand */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            {logoBase64 ? (
              <img
                src={logoBase64}
                alt="Theta Indigo"
                style={{
                  width: '48px',
                  height: '48px',
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: '2px solid #E2E8F0',
                  display: 'flex',
                }}
              />
            ) : (
              <div
                style={{
                  width: '48px',
                  height: '48px',
                  borderRadius: '50%',
                  background: accentColor,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '22px',
                }}
              >
                ✨
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
              <div
                style={{
                  fontSize: '20px',
                  fontWeight: '800',
                  color: '#0F172A',
                  letterSpacing: '1.5px',
                  textTransform: 'uppercase',
                }}
              >
                Theta Indigo
              </div>
              <div style={{ fontSize: '12px', color: '#64748B' }}>indigoblueprint.my.id</div>
            </div>
          </div>

          {/* Middle: Category + Title + Desc */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', flex: 1, justifyContent: 'center', padding: '20px 0' }}>
            <div
              style={{
                display: 'flex',
                alignSelf: 'flex-start',
                fontSize: '13px',
                fontWeight: '700',
                color: '#FFFFFF',
                background: accentColor,
                padding: '6px 18px',
                borderRadius: '999px',
                letterSpacing: '1px',
                textTransform: 'uppercase',
              }}
            >
              {category}
            </div>

            <div
              style={{
                display: 'flex',
                fontSize: displayTitle.length > 50 ? '40px' : '46px',
                fontWeight: '900',
                color: '#0F172A',
                lineHeight: '1.2',
                letterSpacing: '-0.5px',
              }}
            >
              {displayTitle}
            </div>

            <div
              style={{
                display: 'flex',
                fontSize: '18px',
                fontWeight: '400',
                color: '#475569',
                lineHeight: '1.6',
              }}
            >
              {displayDesc}
            </div>
          </div>

          {/* Bottom: Divider + footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderTop: '2px solid #E2E8F0',
              paddingTop: '18px',
            }}
          >
            <div style={{ display: 'flex', fontSize: '13px', color: '#94A3B8', fontWeight: '600' }}>
              Spiritual · Numerologi · Chakra
            </div>
            <div
              style={{
                display: 'flex',
                fontSize: '13px',
                fontWeight: '700',
                color: '#FFFFFF',
                background: accentColor,
                padding: '8px 18px',
                borderRadius: '999px',
              }}
            >
              Baca →
            </div>
          </div>
        </div>

        {/* Right panel — article image, no overlay */}
        {bgImageBase64 ? (
          <img
            src={bgImageBase64}
            alt="Article Banner"
            style={{
              width: '620px',
              height: `${height}px`,
              objectFit: 'cover',
              objectPosition: 'center',
              flexShrink: 0,
              display: 'flex',
            }}
          />
        ) : (
          // Fallback decorative panel when no image
          <div
            style={{
              width: '620px',
              height: `${height}px`,
              display: 'flex',
              flexShrink: 0,
              background: `linear-gradient(135deg, ${accentColor}18 0%, ${accentColor}08 100%)`,
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'column',
              gap: '20px',
            }}
          >
            <div style={{ fontSize: '96px', display: 'flex' }}>✨</div>
            <div
              style={{
                fontSize: '20px',
                color: accentColor,
                fontWeight: '700',
                letterSpacing: '2px',
                textTransform: 'uppercase',
                display: 'flex',
              }}
            >
              Theta Indigo
            </div>
          </div>
        )}
      </div>,
      { width, height }
    );

    const pngArrayBuffer = await imageResponse.arrayBuffer();
    const pngBuffer = Buffer.from(pngArrayBuffer);

    // Save PNG to R2 asynchronously
    saveToR2Buffer(r2Key, pngBuffer, 'image/png').catch((err) => {
      console.warn('Saving OG image to Cloudflare R2 failed:', err);
    });

    return new Response(new Uint8Array(pngBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(pngBuffer.length),
        'Cache-Control': 'public, max-age=86400, s-maxage=86400',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (error: any) {
    console.error('OG image generation failed:', error);
    return new Response('Failed to generate image', { status: 500 });
  }
}
