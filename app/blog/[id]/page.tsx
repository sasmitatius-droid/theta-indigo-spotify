import { Metadata } from 'next';
import Link from 'next/link';
import { queryD1 } from '@/lib/cloudflare-db';
import { getFromR2Json, normalizeR2Url } from '@/lib/r2-client';
import { BlogHtmlContent } from '@/components/blog-html-content';
import { ShareButtons } from '@/components/share-buttons';
import { BlogArticleActions } from '@/components/blog-article-actions';
import { ArrowLeft, Calendar, Tag } from 'lucide-react';
import { DEFAULT_BLOG_CATEGORY, formatBlogDateTime, slugifyCategory } from '@/lib/blog-utils';
import { JsonLd } from '@/components/seo/json-ld';
import { BASE_URL, generateBlogPostingSchema, generateBreadcrumbSchema } from '@/lib/seo-schemas';

interface BlogPost {
  id: string;
  title: string;
  content: string;
  excerpt?: string;
  category: string;
  icon: string;
  bg: string;
  createdAt?: string;
  tags?: string[];
  bannerR2Url?: string;
  imageUrlLandscape?: string;
  imageUrlPortrait?: string;
  views?: number;
}

export const dynamic = 'force-dynamic';

async function getBlogPost(idOrSlug: string): Promise<BlogPost | null> {
  try {
    const rows = await queryD1('SELECT * FROM blogs WHERE id = ? OR slug = ?', [idOrSlug, idOrSlug]);
    const blog = rows[0];
    if (!blog) return null;

    let content = blog.content || '';
    if (!content && blog.contentR2Path) {
      try {
        const payload = await getFromR2Json<{ content: string }>(blog.contentR2Path);
        content = payload.content;
      } catch (err) {
        console.warn('Error fetching blog content from R2:', err);
      }
    }

    let tags: string[] = [];
    if (blog.tags) {
      try {
        tags = typeof blog.tags === 'string' ? JSON.parse(blog.tags) : blog.tags;
      } catch { /* ignore */ }
    }

    return {
      id: String(blog.id),
      title: String(blog.title || 'Tanpa judul'),
      content: String(content || blog.excerpt || 'Konten artikel sedang diproses.'),
      excerpt: String(blog.excerpt || ''),
      category: String(blog.category || DEFAULT_BLOG_CATEGORY),
      icon: String(blog.icon || '📖'),
      bg: String(blog.bg || '1'),
      createdAt: blog.createdAt ? String(blog.createdAt) : undefined,
      tags: Array.isArray(tags) ? tags : [],
      bannerR2Url: blog.bannerR2Url ? normalizeR2Url(String(blog.bannerR2Url)) : undefined,
      imageUrlLandscape: blog.imageUrlLandscape ? normalizeR2Url(String(blog.imageUrlLandscape)) : undefined,
      imageUrlPortrait: blog.imageUrlPortrait ? normalizeR2Url(String(blog.imageUrlPortrait)) : undefined,
      views: Number(blog.views) || 0,
    };
  } catch (err) {
    console.error('Error getting blog post from D1:', err);
    return null;
  }
}

export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  try {
    const post = await getBlogPost(params.id);
    if (!post) {
      return {
        title: 'Artikel Tidak Ditemukan - Theta Indigo Blueprint',
      };
    }

    const BASE_URL = 'https://www.indigoblueprint.my.id';
    const cleanDescription = (post.excerpt || 'Baca artikel spiritual selengkapnya di Theta Indigo Blueprint.')
      .replace(/<[^>]*>/g, '')
      .slice(0, 155);

    const ogBannerR2Url = post.imageUrlLandscape || post.bannerR2Url || '';

    // The composite 2-column PNG image
    const cleanOgPngUrl = `${BASE_URL}/api/og?title=${encodeURIComponent(
      post.title
    )}&description=${encodeURIComponent(cleanDescription)}&category=${encodeURIComponent(
      post.category
    )}&bannerR2Url=${encodeURIComponent(ogBannerR2Url)}&icon=${encodeURIComponent(post.icon)}&bg=${post.bg}`;

    // Pre-warm OG image cache
    fetch(cleanOgPngUrl, { cache: 'no-store' }).catch(() => {});

    let directBannerUrl = '';
    if (ogBannerR2Url) {
      if (ogBannerR2Url.startsWith('http://') || ogBannerR2Url.startsWith('https://')) {
        directBannerUrl = ogBannerR2Url;
      } else if (ogBannerR2Url.startsWith('/')) {
        directBannerUrl = `${BASE_URL}${ogBannerR2Url}`;
      } else {
        directBannerUrl = `${BASE_URL}/${ogBannerR2Url}`;
      }
    }

    const ogImages: Array<{
      url: string;
      secureUrl?: string;
      width?: number;
      height?: number;
      alt?: string;
      type?: string;
    }> = [];

    if (directBannerUrl) {
      const isWebp = directBannerUrl.toLowerCase().endsWith('.webp');
      ogImages.push({
        url: directBannerUrl,
        secureUrl: directBannerUrl,
        width: 1200,
        height: 630,
        alt: post.title,
        type: isWebp ? 'image/webp' : 'image/png',
      });
    }

    ogImages.push({
      url: cleanOgPngUrl,
      secureUrl: cleanOgPngUrl,
      width: 1200,
      height: 630,
      alt: post.title,
      type: 'image/png',
    });

    return {
      title: `${post.title} - Theta Indigo`,
      description: cleanDescription,
      alternates: {
        canonical: `${BASE_URL}/blog/${post.id}`,
      },
      openGraph: {
        type: 'article',
        title: post.title,
        description: cleanDescription,
        url: `${BASE_URL}/blog/${post.id}`,
        siteName: 'Theta Indigo Blueprint',
        images: ogImages,
        publishedTime: post.createdAt,
        authors: ['Theta Indigo Blueprint'],
      },
      twitter: {
        card: 'summary_large_image',
        title: post.title,
        description: cleanDescription,
        images: directBannerUrl ? [directBannerUrl, cleanOgPngUrl] : [cleanOgPngUrl],
      },
    };
  } catch (err) {
    return {
      title: 'Lentera Spiritual - Theta Indigo',
    };
  }
}

export default async function BlogArticlePage({ params }: { params: { id: string } }) {
  try {
    const post = await getBlogPost(params.id);

    if (!post) {
      return (
        <main className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-4">
          <div className="text-center space-y-4 max-w-md">
            <h1 className="text-3xl font-bold text-indigo-400">Artikel Tidak Ditemukan</h1>
            <p className="text-slate-400">Artikel spiritual yang Anda cari mungkin telah dipindahkan atau dihapus.</p>
            <Link
              href="/blog"
              className="inline-flex items-center text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 px-6 py-3 rounded-xl transition-colors shadow-md"
            >
              <ArrowLeft className="w-4 h-4 mr-2" /> Kembali ke Blog
            </Link>
          </div>
        </main>
      );
    }

    const BASE_URL = 'https://www.indigoblueprint.my.id';
    const articleUrl = `${BASE_URL}/blog/${post.id}`;
    
    const rawBanner = post.imageUrlLandscape || post.bannerR2Url || '';
    const cacheBuster = post.createdAt ? `?v=${encodeURIComponent(post.createdAt)}` : '';
    const portraitBannerSrc = post.imageUrlPortrait ? (post.imageUrlPortrait.includes('?') ? post.imageUrlPortrait : `${post.imageUrlPortrait}${cacheBuster}`) : undefined;

    // 2-Column Banner URL (Left: Logo, Category, Title, Excerpt; Right: Visual Image)
    // Must be an ABSOLUTE URL — Facebook's crawler cannot resolve relative URLs
    const ogBanner2ColumnUrl = `${BASE_URL}/api/og?title=${encodeURIComponent(
      post.title
    )}&description=${encodeURIComponent(
      (post.excerpt || post.title).slice(0, 140)
    )}&category=${encodeURIComponent(post.category)}&bannerR2Url=${encodeURIComponent(rawBanner)}`;

    // Absolute banner URL for structured data (JSON-LD): prefer direct banner, fallback to composite OG URL
    let absoluteBannerForSchema = ogBanner2ColumnUrl;
    if (rawBanner) {
      if (rawBanner.startsWith('http://') || rawBanner.startsWith('https://')) {
        absoluteBannerForSchema = rawBanner;
      } else if (rawBanner.startsWith('/')) {
        absoluteBannerForSchema = `${BASE_URL}${rawBanner}`;
      } else {
        absoluteBannerForSchema = `${BASE_URL}/${rawBanner}`;
      }
    }

    // JSON-LD Structured Data
    const blogArticleSchemas = [
      generateBlogPostingSchema({
        id: post.id,
        title: post.title,
        excerpt: post.excerpt,
        category: post.category,
        createdAt: post.createdAt,
        bannerSrc: absoluteBannerForSchema,
        tags: post.tags,
      }),
      generateBreadcrumbSchema([
        { name: 'Beranda', item: '/' },
        { name: 'Blog', item: '/blog' },
        { name: post.title, item: `/blog/${post.id}` },
      ]),
    ];

    return (
      <main className="min-h-screen bg-slate-950 text-white pb-24 selection:bg-indigo-500 selection:text-white">
        {/* JSON-LD Structured Data */}
        <JsonLd data={blogArticleSchemas} />

        {/* Background glow effects */}
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[600px] h-[300px] rounded-full bg-indigo-650/10 blur-[100px] pointer-events-none" />

        <article className="max-w-3xl mx-auto px-4 pt-10 md:pt-16 space-y-8 relative z-10">
          <Link
            href="/blog"
            className="inline-flex items-center text-sm text-indigo-400 hover:text-indigo-300 font-semibold transition-colors mb-2"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Semua Artikel
          </Link>

          {/* Action Buttons */}
          <BlogArticleActions 
            title={post.title} 
            excerpt={post.excerpt || ''} 
            category={post.category}
            bannerR2Url={post.bannerR2Url}
            imageUrlLandscape={post.imageUrlLandscape}
            imageUrlPortrait={portraitBannerSrc}
            targetId="pdf-content-container" 
          />

          {/* Container for PDF Generation */}
          <div id="pdf-content-container" className="space-y-8 bg-slate-950 p-2 md:p-4 rounded-xl">
            {/* Dynamic 2-Column Banner (Left: Title & Excerpt, Right: AI Image) */}
            <div className="banner aspect-[1200/630] w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 relative flex items-center justify-center shadow-2xl">
              <img
                className="banner-background w-full h-full object-cover object-center absolute inset-0 z-0"
                src={`/api/og?title=${encodeURIComponent(post.title)}&description=${encodeURIComponent((post.excerpt || post.title).slice(0, 140))}&category=${encodeURIComponent(post.category)}&bannerR2Url=${encodeURIComponent(rawBanner)}`}
                alt={post.title}
              />
            </div>

            {/* Article Meta */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
                <Link
                  href={`/blog?kategori=${slugifyCategory(post.category)}`}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-semibold bg-indigo-500/10 text-indigo-400 hover:bg-indigo-500/20 transition-all border border-indigo-500/20"
                >
                  <Tag className="w-3.5 h-3.5" />
                  {post.category}
                </Link>
                {post.createdAt && (
                  <span className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5" />
                    {formatBlogDateTime(post.createdAt)}
                  </span>
                )}
                {post.views !== undefined && post.views > 0 && (
                  <span className="flex items-center gap-1.5 text-slate-400">
                    👁️ {post.views} dibaca
                  </span>
                )}
              </div>

              {post.tags && post.tags.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {post.tags.map((t) => (
                    <Link
                      key={t}
                      href={`/blog?tag=${encodeURIComponent(t)}`}
                      className="text-xs px-2.5 py-0.5 rounded-md bg-slate-800 text-indigo-300 border border-slate-700 hover:border-indigo-500 transition-colors"
                    >
                      #{t}
                    </Link>
                  ))}
                </div>
              )}

              <h1 className="text-3xl md:text-5xl font-extrabold text-white leading-tight">{post.title}</h1>
            </div>

            {/* Article Body */}
            <div className="bg-white rounded-2xl p-6 md:p-12 border border-slate-200 text-gray-900 shadow-xl leading-relaxed">
              <BlogHtmlContent content={post.content} />
            </div>
          </div>

          {/* Share Buttons */}
          <ShareButtons id={post.id} title={post.title} excerpt={post.excerpt} />
        </article>
      </main>
    );
  } catch (err) {
    console.error('BlogArticlePage render error:', err);
    return (
      <main className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-4">
        <div className="text-center space-y-4 max-w-md">
          <h1 className="text-3xl font-bold text-indigo-400">Terjadi Kendala Memuat Artikel</h1>
          <p className="text-slate-400">Silakan kembali ke daftar artikel blog.</p>
          <Link
            href="/blog"
            className="inline-flex items-center text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 px-6 py-3 rounded-xl transition-colors shadow-md"
          >
            <ArrowLeft className="w-4 h-4 mr-2" /> Kembali ke Blog
          </Link>
        </div>
      </main>
    );
  }
}
