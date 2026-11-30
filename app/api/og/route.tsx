import { ImageResponse } from 'next/og';
import { NextRequest } from 'next/server';
import crypto from 'crypto';
import { saveToR2Buffer, getFromR2Buffer, R2_BUCKET_NAME } from '@/lib/r2-client';
import { generateImagePrompt } from '@/lib/banner-generator';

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

async function getLogoBase64(): Promise<string> {
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || 'https://www.indigoblueprint.my.id').replace(/\/$/, '');
  try {
    const res = await fetch(`${baseUrl}/logo-indigo.png`, { cache: 'force-cache' });
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      return `data:image/png;base64,${buf.toString('base64')}`;
    }
  } catch (err) {
    console.warn('Failed to load logo-indigo.png:', err);
  }
  return '';
}

async function getCachedPngFromR2(key: string): Promise<Buffer | null> {
  try {
    const obj = await getFromR2Buffer(key);
    if (!obj || !obj.buffer || obj.buffer.length < 3000) return null;
    // Reject error strings (JSON or HTML)
    if (obj.buffer[0] === 0x7b || obj.buffer[0] === 0x3c) return null;
    return obj.buffer;
  } catch {
    return null;
  }
}

function isWebpBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && // RIFF
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50  // WEBP
  );
}

function detectImageMime(buf: Buffer, fallback = 'image/jpeg'): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 3 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (isWebpBuffer(buf)) return 'image/webp';
  return fallback;
}

async function fetchImageAsBase64(imageUrl: string, timeoutMs = 4000, allowWebpProxy = true): Promise<string> {
  if (!imageUrl) return '';
  // Fast-path: if URL clearly points to .webp, convert directly via wsrv.nl without downloading WebP first
  if (allowWebpProxy && !imageUrl.includes('wsrv.nl') && /\.webp(\?|$)/i.test(imageUrl)) {
    const proxyUrl = `https://wsrv.nl/?url=${encodeURIComponent(imageUrl)}&output=jpg&w=800`;
    return await fetchImageAsBase64(proxyUrl, timeoutMs, false);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(imageUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; IndigoBot/1.0)',
        'Accept': 'image/png,image/jpeg,image/gif,image/*',
      },
      cache: 'no-store',
    });
    if (res.ok) {
      const mime = res.headers.get('content-type') || 'image/jpeg';
      if (mime.includes('application/json') || mime.includes('text/html')) {
        return '';
      }
      const rawBuf = Buffer.from(await res.arrayBuffer());
      if (rawBuf.length < 3000 || rawBuf[0] === 0x7b || rawBuf[0] === 0x3c) {
        return '';
      }
      // Satori (ImageResponse) does not support WebP; convert via wsrv.nl if WebP
      if (isWebpBuffer(rawBuf) || mime.includes('webp')) {
        if (allowWebpProxy && !imageUrl.includes('wsrv.nl')) {
          const proxyUrl = `https://wsrv.nl/?url=${encodeURIComponent(imageUrl)}&output=jpg&w=1200`;
          return await fetchImageAsBase64(proxyUrl, 3500, false);
        }
        return '';
      }
      const actualMime = detectImageMime(rawBuf, mime.split(';')[0].trim() || 'image/jpeg');
      return `data:${actualMime};base64,${rawBuf.toString('base64')}`;
    }
    console.warn(`[OG Route] Image fetch returned ${res.status}: ${imageUrl.slice(0, 100)}`);
  } catch (err) {
    console.warn('[OG Route] Failed to load image:', (err as Error).message?.slice(0, 100));
  } finally {
    clearTimeout(timeout);
  }
  return '';
}

async function getBgImageBase64(bannerR2Url: string, category: string, title: string, description: string, isVertical: boolean): Promise<string> {
  // 1. Try R2 direct S3 fetch first (native aws4fetch, fast and reliable)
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
          if (!isWebpBuffer(buf) && !r2Key.toLowerCase().endsWith('.webp')) {
            return `data:${detectImageMime(buf)};base64,${buf.toString('base64')}`;
          }
          // Convert WebP banner to JPEG for Satori compatibility (fast timeout, never block)
          const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || 'https://www.indigoblueprint.my.id').replace(/\/$/, '');
          const publicImgUrl = `${baseUrl}/api/r2/${r2Key}`;
          const converted = await fetchImageAsBase64(`https://wsrv.nl/?url=${encodeURIComponent(publicImgUrl)}&output=jpg&w=1200`, 3500, false);
          return converted;
        }
      } catch (err) {
        console.warn('[OG Route] Direct R2 fetch error:', (err as Error).message);
      }
    }

    // Fallback if not found in R2 directly: try fetching URL
    let fullFetchUrl = cleanUrl;
    if (cleanUrl.startsWith('/')) {
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.indigoblueprint.my.id';
      fullFetchUrl = `${baseUrl.replace(/\/$/, '')}${cleanUrl}`;
    }

    const result = await fetchImageAsBase64(fullFetchUrl, 3500);
    if (result) return result;
  }

  // 2. Fallback: generate via Pollinations AI with fast turbo model and 6s timeout
  try {
    const titleSeed = Math.abs((title + category).split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)) % 999983;
    const prompt = generateImagePrompt({ title, category, excerpt: description }, isVertical);
    const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${isVertical ? 1080 : 1200}&height=${isVertical ? 1920 : 630}&model=turbo&nologo=true&seed=${titleSeed}`;

    const result = await fetchImageAsBase64(pollinationsUrl, 6000);
    return result;
  } catch {
    return '';
  }
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const getParam = (name: string) => searchParams.get(name) || searchParams.get(`,${name}`);
    const title = (getParam('title') || 'Wawasan Spiritual').slice(0, 120);
    const description = (getParam('description') || 'Menelusuri cetak biru energi, chakra, dan takdir jiwa.').slice(0, 200);
    const category = (getParam('category') || 'Spiritualitas').slice(0, 40);
    const bannerR2Url =
      getParam('bannerR2Url') ||
      getParam('imageUrlLandscape') ||
      getParam('imageUrlPortrait') ||
      getParam('bgUrl') ||
      '';
    const format = getParam('format');
    const isVertical = format === 'vertical' || format === 'tiktok';
    const isSquare = format === 'square' || format === 'podcast';

    const displayTitle = title.length > 90 ? title.slice(0, 87) + '…' : title;
    const displayDesc = description.length > 140 ? description.slice(0, 137) + '…' : description;
    const accentColor = getCategoryColor(category);

    // Cache key for R2
    const formatTag = isSquare ? 'square' : isVertical ? 'vert' : 'horiz';
    const cacheHash = crypto
      .createHash('md5')
      .update(`${title}-${description}-${category}-${bannerR2Url || 'noimg'}-${formatTag}-v17-fb-path-2col-fallback`)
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
    const logoBase64 = await getLogoBase64();
    // Only fetch article background image if bannerR2Url is provided.
    // When empty, skip Pollinations AI entirely (it takes 10-18s and causes
    // WhatsApp/Telegram timeout). The layout renders fine without a right-side image.
    const bgImageBase64 = bannerR2Url
      ? await getBgImageBase64(bannerR2Url, category, title, description, isVertical)
      : '';

    const width = isSquare ? 1200 : isVertical ? 540 : 1200;
    const height = isSquare ? 1200 : isVertical ? 960 : 630;

    // ─────────────────────────────────────────────────────────────────────
    // SQUARE (1:1 Podcast Cover) LAYOUT (1200x1200 PNG for Spotify/Apple Podcasts)
    // ─────────────────────────────────────────────────────────────────────
    if (isSquare) {
      const imageAreaHeight = 840;
      const textAreaHeight = height - imageAreaHeight;

      const imageResponse = new ImageResponse(
        <div
          style={{
            width: `${width}px`,
            height: `${height}px`,
            display: 'flex',
            flexDirection: 'column',
            background: '#0F172A',
            fontFamily: 'sans-serif',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {bgImageBase64 ? (
            <img
              src={bgImageBase64}
              alt="Episode Banner"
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
                background: `linear-gradient(135deg, ${accentColor} 0%, #1E1B4B 100%)`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: '120px', display: 'flex' }}>✨</span>
            </div>
          )}

          <div
            style={{
              width: `${width}px`,
              height: `${textAreaHeight}px`,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: '36px 52px',
              background: '#FFFFFF',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                {logoBase64 ? (
                  <img
                    src={logoBase64}
                    alt="Theta Indigo"
                    style={{
                      width: '52px',
                      height: '52px',
                      borderRadius: '50%',
                      objectFit: 'cover',
                      border: '2px solid #E2E8F0',
                      display: 'flex',
                    }}
                  />
                ) : null}
                <div style={{ display: 'flex', fontSize: '22px', fontWeight: '800', color: '#0F172A', letterSpacing: '1.2px', textTransform: 'uppercase' }}>
                  Theta Indigo Podcast
                </div>
              </div>
              <div
                style={{
                  display: 'flex',
                  fontSize: '18px',
                  fontWeight: '700',
                  color: '#FFFFFF',
                  background: accentColor,
                  padding: '8px 22px',
                  borderRadius: '999px',
                  textTransform: 'uppercase',
                }}
              >
                {category}
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                fontSize: displayTitle.length > 55 ? '40px' : '46px',
                fontWeight: '900',
                color: '#0F172A',
                lineHeight: '1.22',
                letterSpacing: '-0.5px',
              }}
            >
              {displayTitle}
            </div>
          </div>
        </div>,
        { width, height }
      );

      const pngArrayBuffer = await imageResponse.arrayBuffer();
      const pngBuffer = Buffer.from(pngArrayBuffer);

      saveToR2Buffer(r2Key, pngBuffer, 'image/png').catch((err) => {
        console.warn('Saving Square OG image to Cloudflare R2 failed:', err);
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
    // VERTICAL (TikTok 9:16) LAYOUT (540x960, optimized for Edge Worker CPU)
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
              <span style={{ fontSize: '56px', display: 'flex' }}>✨</span>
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
              padding: '24px 28px 20px 28px',
              background: '#FFFFFF',
              flexShrink: 0,
            }}
          >
            {/* Top row: Category Badge */}
            <div
              style={{
                display: 'flex',
                alignSelf: 'flex-start',
                fontSize: '13px',
                fontWeight: '700',
                color: '#FFFFFF',
                background: accentColor,
                padding: '5px 14px',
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
                gap: '8px',
                flex: 1,
                justifyContent: 'center',
                padding: '8px 0',
              }}
            >
              {/* Title */}
              <div
                style={{
                  display: 'flex',
                  fontSize:
                    displayTitle.length <= 40
                      ? '26px'
                      : displayTitle.length <= 70
                      ? '22px'
                      : '19px',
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
                  fontSize: '13px',
                  fontWeight: '400',
                  color: '#374151',
                  lineHeight: '1.45',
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
                paddingTop: '14px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                {logoBase64 ? (
                  <img
                    src={logoBase64}
                    alt="Theta Indigo"
                    style={{
                      width: '34px',
                      height: '34px',
                      borderRadius: '50%',
                      objectFit: 'cover',
                      border: '1.5px solid #E5E7EB',
                      display: 'flex',
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: '34px',
                      height: '34px',
                      borderRadius: '50%',
                      background: accentColor,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '16px',
                    }}
                  >
                    ✨
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                  <div
                    style={{
                      fontSize: '14px',
                      fontWeight: '800',
                      color: '#111827',
                      letterSpacing: '1px',
                      textTransform: 'uppercase',
                    }}
                  >
                    THETA INDIGO
                  </div>
                  <div style={{ fontSize: '11px', color: '#6B7280', fontWeight: '500' }}>
                    indigoblueprint.my.id
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  fontSize: '12px',
                  fontWeight: '700',
                  color: '#FFFFFF',
                  background: accentColor,
                  padding: '6px 14px',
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
    // 2 Kolom per revisi-banner.md: Kolom Kiri = GAMBAR (50%), Kolom Kanan = TEKS (50%)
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
        {/* Left panel — article image (600px / 50% width) */}
        {bgImageBase64 ? (
          <img
            src={bgImageBase64}
            alt="Article Banner"
            style={{
              width: '600px',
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
              width: '600px',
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

        {/* Right panel — white background, text content (600px / 50% width) */}
        <div
          style={{
            width: '600px',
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
                fontSize: displayTitle.length > 50 ? '38px' : '44px',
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
