import { NextRequest, NextResponse } from 'next/server';
import { getFromR2Buffer } from '@/lib/r2-client';

export const dynamic = 'force-dynamic';

const R2_PUBLIC_BASE = (
  process.env.R2_PUBLIC_URL || 'https://pub-3dfac1ebd38a458faff5626cae902ad2.r2.dev'
).replace(/\/$/, '');

function getMimeType(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'webp': return 'image/webp';
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'svg': return 'image/svg+xml';
    case 'mp3': return 'audio/mpeg';
    case 'json': return 'application/json';
    case 'xml': return 'application/xml';
    default: return 'application/octet-stream';
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { key: string[] } }
) {
  try {
    const keyArray = params?.key;
    if (!keyArray || keyArray.length === 0) {
      return new NextResponse('Key is required', { status: 400 });
    }

    const key = keyArray.join('/');
    const isXml = key.toLowerCase().endsWith('.xml');
    const cacheHeader = isXml
      ? 'no-cache, no-store, must-revalidate, max-age=0, s-maxage=0'
      : 'public, max-age=31536000, immutable';

    // 1. Fetch directly from Cloudflare R2 via authenticated S3 API
    const directObj = await getFromR2Buffer(key);
    if (directObj) {
      const contentType = directObj.contentType || getMimeType(key);
      const totalLength = directObj.buffer.length;
      const rangeHeader = request.headers.get('range');

      const baseHeaders: Record<string, string> = {
        'Content-Type': contentType,
        'Cache-Control': cacheHeader,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      };

      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const parts = rangeHeader.replace('bytes=', '').split('-');
        const start = parts[0] ? parseInt(parts[0], 10) : 0;
        const end = parts[1] ? Math.min(parseInt(parts[1], 10), totalLength - 1) : totalLength - 1;

        if (!isNaN(start) && !isNaN(end) && start >= 0 && start <= end && start < totalLength) {
          const chunk = directObj.buffer.subarray(start, end + 1);
          return new Response(new Uint8Array(chunk), {
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Range': `bytes ${start}-${end}/${totalLength}`,
              'Content-Length': String(chunk.length),
            },
          });
        }
        return new NextResponse(null, {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${totalLength}` },
        });
      }

      return new Response(new Uint8Array(directObj.buffer), {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(totalLength) },
      });
    }

    // 2. Fallback to public R2 URL if not found directly
    const url = `${R2_PUBLIC_BASE}/${key}`;
    const res = await fetch(url, { method: 'GET' });

    if (res.status === 404 || res.status === 403) {
      return new NextResponse('Object not found', { status: 404 });
    }

    if (!res.ok) {
      console.error(`[R2 Proxy] Upstream error ${res.status} for key: ${key}`);
      return new NextResponse('Failed to fetch object from R2', { status: 502 });
    }

    const contentType = res.headers.get('content-type') || getMimeType(key);
    const contentLength = res.headers.get('content-length');
    const body = await res.arrayBuffer();

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    };
    if (contentLength) headers['Content-Length'] = contentLength;

    return new Response(body, { status: 200, headers });
  } catch (err: any) {
    console.error('[R2 Proxy] Fetch error:', err);
    return new NextResponse('Failed to fetch object from R2', { status: 500 });
  }
}

export async function HEAD(
  request: NextRequest,
  { params }: { params: { key: string[] } }
) {
  try {
    const keyArray = params?.key;
    if (!keyArray || keyArray.length === 0) {
      return new NextResponse(null, { status: 400 });
    }

    const key = keyArray.join('/');
    const isXml = key.toLowerCase().endsWith('.xml');
    const cacheHeader = isXml
      ? 'no-cache, no-store, must-revalidate, max-age=0, s-maxage=0'
      : 'public, max-age=31536000, immutable';

    const directObj = await getFromR2Buffer(key);
    if (directObj) {
      const contentType = directObj.contentType || getMimeType(key);
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(directObj.buffer.length),
          'Accept-Ranges': 'bytes',
          'Cache-Control': cacheHeader,
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    const url = `${R2_PUBLIC_BASE}/${key}`;

    const res = await fetch(url, { method: 'HEAD' });

    if (!res.ok) {
      return new NextResponse(null, { status: 404 });
    }

    const contentType = res.headers.get('content-type') || getMimeType(key);
    const contentLength = res.headers.get('content-length') || '0';

    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': contentLength,
        'Cache-Control': cacheHeader,
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
