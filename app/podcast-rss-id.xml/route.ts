import { queryD1 } from '@/lib/cloudflare-db';
import { getR2PodcastAudioMap, normalizeR2Url } from '@/lib/r2-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function escapeXml(unsafe: string): string {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
      default: return c;
    }
  });
}

/** Estimate MM:SS duration from MP3 file size (assuming ~32 KB/s = 256kbps mono) */
function estimateDuration(fileSizeBytes: number): string {
  const seconds = Math.max(30, Math.round(fileSizeBytes / 32768));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export async function GET() {
  const baseUrl = 'https://www.indigoblueprint.my.id';
  const feedUrl = `${baseUrl}/podcast-rss-id.xml`;

  try {
    const [blogs, r2AudioMap] = await Promise.all([
      queryD1<{ id: string; title: string; excerpt: string; category: string; createdAt: string; bannerR2Url?: string; imageUrlLandscape?: string }>(
        'SELECT id, title, excerpt, category, createdAt, bannerR2Url, imageUrlLandscape FROM blogs WHERE published = 1 OR status = ? ORDER BY createdAt DESC LIMIT 50',
        ['published']
      ),
      getR2PodcastAudioMap(),
    ]);

    // Only include articles that already have a real TTS audio in R2
    // Articles without audio are skipped — no fallback to meditation.mp3
    const blogsWithAudio = blogs.filter((blog) =>
      r2AudioMap.idMap.has(blog.id.toLowerCase())
    );

    const itemsXml = blogsWithAudio
      .map((blog) => {
        const pubDate = blog.createdAt ? new Date(blog.createdAt).toUTCString() : new Date().toUTCString();
        const articleLink = `${baseUrl}/blog/${blog.id}`;

        // r2Audio is guaranteed to exist here (filtered above)
        const r2Audio = r2AudioMap.idMap.get(blog.id.toLowerCase())!;
        const audioUrl = r2Audio.url;
        const audioLength = r2Audio.length;
        const duration = estimateDuration(parseInt(audioLength, 10));

        const rawBanner = blog.imageUrlLandscape || blog.bannerR2Url || '';
        const normalizedBanner = rawBanner ? normalizeR2Url(rawBanner) : '';
        const episodeImageUrl = normalizedBanner
          ? `${baseUrl}/api/og?title=${encodeURIComponent(blog.title)}&description=${encodeURIComponent((blog.excerpt || '').slice(0, 120))}&category=${encodeURIComponent(blog.category || 'Spiritual')}&bannerR2Url=${encodeURIComponent(normalizedBanner)}&format=square&v=${encodeURIComponent(blog.createdAt || blog.id)}`
          : `${baseUrl}/logo.png`;

        return `
    <item>
      <title>${escapeXml(blog.title)}</title>
      <link>${articleLink}</link>
      <description>${escapeXml(blog.excerpt || '')}</description>
      <enclosure url="${audioUrl}" length="${audioLength}" type="audio/mpeg" />
      <category>${escapeXml(blog.category || 'Spiritual')}</category>
      <pubDate>${pubDate}</pubDate>
      <guid isPermaLink="true">${articleLink}</guid>
      <itunes:author>Theta Indigo Blueprint</itunes:author>
      <itunes:summary>${escapeXml(blog.excerpt || '')}</itunes:summary>
      <itunes:duration>${duration}</itunes:duration>
      <itunes:explicit>false</itunes:explicit>
      <itunes:image href="${escapeXml(episodeImageUrl)}" />
    </item>`;
      })
      .join('');

    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel>
  <title>Theta Indigo Podcast (Bahasa Indonesia)</title>
  <link>${baseUrl}</link>
  <description>Podcast wawasan spiritual harian tentang Numerologi, Human Design, Wuku &amp; Weton Jawa, Bazi, serta panduan energi jiwa oleh Theta Indigo Blueprint.</description>
  <language>id-ID</language>
  <copyright>© ${new Date().getFullYear()} Theta Indigo Blueprint</copyright>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
  <atom:link href="${feedUrl}" rel="self" type="application/rss+xml" />
  <itunes:type>episodic</itunes:type>
  <itunes:summary>Podcast wawasan spiritual harian tentang Numerologi, Human Design, Wuku &amp; Weton Jawa, Bazi, serta panduan energi jiwa oleh Theta Indigo Blueprint.</itunes:summary>
  <itunes:image href="${baseUrl}/logo.png" />
  <itunes:category text="Religion &amp; Spirituality">
    <itunes:category text="Spirituality" />
  </itunes:category>
  <itunes:author>Theta Indigo Blueprint</itunes:author>
  <itunes:owner>
    <itunes:name>Theta Indigo Blueprint</itunes:name>
    <itunes:email>sasmitatius@gmail.com</itunes:email>
  </itunes:owner>
  <itunes:explicit>false</itunes:explicit>
  ${itemsXml}
</channel>
</rss>`.trim();

    return new Response(rssXml, {
      headers: {
        'Content-Type': 'application/rss+xml; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0, s-maxage=0',
        'Pragma': 'no-cache',
        'Expires': '0',
      },
    });
  } catch (err: any) {
    console.error('Error generating Indonesian Podcast RSS feed:', err);
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Error</title><description>${escapeXml(err.message)}</description></channel></rss>`,
      {
        status: 500,
        headers: {
          'Content-Type': 'application/rss+xml; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
        },
      }
    );
  }
}
