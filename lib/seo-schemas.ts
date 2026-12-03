export const BASE_URL = 'https://www.indigoblueprint.my.id';

export interface BreadcrumbItem {
  name: string;
  item: string;
}

export interface FAQItem {
  question: string;
  answer: string;
}

export interface BlogPostSchemaData {
  id: string;
  title: string;
  excerpt?: string;
  category?: string;
  createdAt?: string;
  bannerSrc?: string;
  authorName?: string;
  tags?: string[];
}

/**
  * Organization Schema for Schema.org
  */
export function generateOrganizationSchema() {
  return {
    '@type': 'Organization',
    '@id': `${BASE_URL}/#organization`,
    name: 'Theta Indigo Blueprint',
    url: BASE_URL,
    logo: {
      '@type': 'ImageObject',
      url: `${BASE_URL}/logo.png`,
      width: 512,
      height: 512,
    },
    sameAs: [
      'https://open.spotify.com/show/0whUj302E27xXwnhzVAe2Z',
      'https://www.facebook.com/share/1M8KnUPiuc/',
      'https://www.instagram.com/thetaindigo168/',
      'https://www.linkedin.com/company/143040411/',
      'https://t.me/thetaindigo',
      'https://www.youtube.com/@thetaindigo',
    ],
    description:
      'Platform spiritual modern bertenaga AI untuk analisis energi, numerologi, Human Design, weton & wuku Jawa, Bazi four pillars, dan 7 chakra.',
    inLanguage: 'id-ID',
  };
}

/**
  * WebSite Schema with Sitelinks Search Box
  */
export function generateWebSiteSchema() {
  return {
    '@type': 'WebSite',
    '@id': `${BASE_URL}/#website`,
    url: BASE_URL,
    name: 'Theta Indigo Blueprint',
    description:
      'Platform spiritual modern bertenaga AI untuk analisis energi, numerologi, chakra, dan jalan hidup',
    publisher: { '@id': `${BASE_URL}/#organization` },
    inLanguage: 'id-ID',
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${BASE_URL}/blog?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

/**
  * SoftwareApplication / WebApplication Schema
  */
export function generateWebApplicationSchema({
  name = 'Theta Indigo Blueprint - Platform Spiritual AI',
  description = 'Aplikasi web pemetaan jiwa terpadu yang menggabungkan Numerologi AI, Weton & Wuku Jawa, Bazi Four Pillars, Human Design, dan Analisis 7 Chakra.',
  url = BASE_URL,
}: {
  name?: string;
  description?: string;
  url?: string;
} = {}) {
  return {
    '@type': 'SoftwareApplication',
    '@id': `${url}/#softwareapplication`,
    name,
    description,
    url,
    applicationCategory: 'LifestyleApplication',
    operatingSystem: 'All',
    browserRequirements: 'Requires JavaScript. Requires HTML5.',
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'IDR',
      lowPrice: '0',
      highPrice: '150000',
      offerCount: '2',
    },
    featureList: [
      'Analisis Numerologi AI & Peta Jalan Hidup',
      'Kalkulator Weton & 30 Wuku Pawukon Jawa',
      'Bazi Four Pillars & 5 Elemen Kosmis',
      'Human Design BodyGraph & 9 Center',
      'Analisis 7 Chakra & Spektrum Aura',
      'Laporan PDF Personal Soul Blueprint 16-Bab',
    ],
    publisher: { '@id': `${BASE_URL}/#organization` },
    inLanguage: 'id-ID',
  };
}

/**
  * FAQPage Schema for Google Rich Results
  */
export function generateFAQSchema(faqs: FAQItem[]) {
  return {
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };
}

/**
  * BreadcrumbList Schema for Google Rich Snippets
  */
export function generateBreadcrumbSchema(breadcrumbs: BreadcrumbItem[]) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbs.map((b, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: b.name,
      item: b.item.startsWith('http') ? b.item : `${BASE_URL}${b.item}`,
    })),
  };
}

/**
  * BlogPosting Schema for Google Articles Rich Results
  */
export function generateBlogPostingSchema(post: BlogPostSchemaData) {
  const articleUrl = `${BASE_URL}/blog/${post.id}`;
  const pubDate = post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString();
  const keywordsStr = Array.isArray(post.tags) && post.tags.length > 0 ? post.tags.join(', ') : undefined;

  // Ensure banner URL is always absolute (for Google, WhatsApp, Facebook crawlers)
  let banner = post.bannerSrc || `${BASE_URL}/logo.png`;
  if (banner && !banner.startsWith('http://') && !banner.startsWith('https://')) {
    banner = banner.startsWith('/') ? `${BASE_URL}${banner}` : `${BASE_URL}/${banner}`;
  }

  return {
    '@type': 'BlogPosting',
    '@id': articleUrl,
    headline: post.title,
    description: post.excerpt || 'Baca artikel spiritual selengkapnya di Theta Indigo Blueprint.',
    datePublished: pubDate,
    dateModified: pubDate,
    author: {
      '@type': 'Organization',
      name: post.authorName || 'Theta Indigo Blueprint',
      url: BASE_URL,
    },
    publisher: {
      '@type': 'Organization',
      name: 'Theta Indigo Blueprint',
      url: BASE_URL,
      logo: {
        '@type': 'ImageObject',
        url: `${BASE_URL}/logo.png`,
      },
    },
    image: [banner],
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': articleUrl,
    },
    articleSection: post.category || 'Esensi Kehidupan',
    ...(keywordsStr ? { keywords: keywordsStr } : {}),
    inLanguage: 'id-ID',
  };
}

/**
  * Instant Indexing Ping (Google Sitemap & IndexNow Protocol)
  */
export async function pingFastIndexing(articleId: string) {
  const articleUrl = `${BASE_URL}/blog/${articleId}`;

  const results = await Promise.allSettled([
    // 1. Ping Google Sitemap
    fetch(`https://www.google.com/ping?sitemap=${encodeURIComponent(`${BASE_URL}/sitemap.xml`)}`),
    // 2. Ping IndexNow Protocol (Bing, Yandex, Seznam, Naver)
    fetch('https://api.indexnow.org/IndexNow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: 'www.indigoblueprint.my.id',
        key: 'pub_7a9f2b6c3d8e4f1a9b2c6d3e7f0a1b4c',
        keyLocation: `${BASE_URL}/sitemap.xml`,
        urlList: [articleUrl, `${BASE_URL}/sitemap.xml`],
      }),
    }),
  ]);

  console.log(`🚀 Fast indexing notifications sent for article ${articleId}`);
  return results;
}

/**
  * PodcastSeries Schema for Spotify & Audio Discovery
  */
export function generatePodcastSeriesSchema() {
  return {
    '@type': 'PodcastSeries',
    '@id': `${BASE_URL}/#podcastseries`,
    name: 'Theta Indigo Podcast',
    description:
      'Wawasan harian seputar Numerologi, Human Design, Wuku & Weton Jawa, Bazi, serta tips spiritual jiwa dalam format audio.',
    url: 'https://open.spotify.com/show/0whUj302E27xXwnhzVAe2Z',
    webFeed: `${BASE_URL}/podcast-rss-id.xml`,
    author: { '@id': `${BASE_URL}/#organization` },
    inLanguage: ['id-ID', 'en-US'],
  };
}
