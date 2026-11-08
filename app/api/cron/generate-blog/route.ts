import { NextResponse } from 'next/server';
import { executeD1, queryD1 } from '@/lib/cloudflare-db';
import { saveToR2Json } from '@/lib/r2-client';
import { BLOG_CATEGORY_PRESETS, DEFAULT_BLOG_CATEGORY, SUBTOPICS_POOL } from '@/lib/blog-utils';
import { generateId } from '@/lib/utils';
import { shareToFacebookPage } from '@/lib/facebook-share';
import { sendTelegramReport } from '@/lib/telegram-report';
import { sendBulkNewsletter } from '@/lib/resend-email';
import { checkDuplicateTitle, checkSimilarTitle, slugifyUnique } from '@/lib/title-validator';
import { generateAndUploadArticleBanners } from '@/lib/banner-generator';
import { pingFastIndexing } from '@/lib/seo-schemas';

export const dynamic = 'force-dynamic';

function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-');
}

async function getAutoBlogSettings() {
  try {
    const rows = await queryD1('SELECT value FROM settings WHERE key = ?', ['auto_blog']);
    return rows[0]?.value ? JSON.parse(rows[0].value) : null;
  } catch {
    return null;
  }
}

// Rotasi berurutan Sub-topik (Wuku, Bazi, Human Design, Chakra, dll) -> dipetakan ke 6 Kategori Pilar Utama
async function getNextSubtopicByRotation(): Promise<{ subtopic: string; pillar: string }> {
  try {
    const rows = await queryD1('SELECT value FROM settings WHERE key = ?', ['cron_last_subtopic']);
    const lastSub = rows[0]?.value || null;
    if (lastSub) {
      const lastIndex = SUBTOPICS_POOL.findIndex((item) => item.subtopic === lastSub);
      const nextIndex = (lastIndex + 1) % SUBTOPICS_POOL.length;
      return SUBTOPICS_POOL[nextIndex];
    }
  } catch {
    // Ignore, fallback to index 0
  }
  return SUBTOPICS_POOL[0];
}

async function saveLastSubtopic(subtopic: string) {
  try {
    await executeD1(
      `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['cron_last_subtopic', subtopic]
    );
  } catch {
    // Non-critical, ignore
  }
}

// Ambil seluruh judul artikel terdaftar dari D1 untuk mencegah duplikasi & similarity
async function getRecentTitles(): Promise<string[]> {
  try {
    const rows = await queryD1<{ title: string }>(
      `SELECT title FROM blogs ORDER BY createdAt DESC`
    );
    return rows.map((r) => r.title.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

async function getExistingSlugs(): Promise<string[]> {
  try {
    const rows = await queryD1<{ slug: string }>(`SELECT slug FROM blogs`);
    return rows.map((r) => r.slug).filter(Boolean);
  } catch {
    return [];
  }
}

async function saveBlogPost(id: string, post: any) {
  const r2Key = `blogs/${id}.json`;
  await saveToR2Json(r2Key, { content: post.content });
  
  const existingSlugs = await getExistingSlugs();
  const slug = slugifyUnique(post.title, existingSlugs);
  const now = new Date().toISOString();
  const tagsJson = Array.isArray(post.tags) ? JSON.stringify(post.tags) : null;

  await executeD1(
    `INSERT INTO blogs (id, title, slug, category, excerpt, icon, bg, published, status, createdAt, contentR2Path, generatorSource, tags, bannerR2Url, imageUrlLandscape, imageUrlPortrait)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'published', ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      post.title,
      slug,
      post.category,
      post.excerpt,
      post.icon || '📖',
      post.bg || '1',
      now,
      r2Key,
      post.generatorSource,
      tagsJson,
      post.bannerR2Url || null,
      post.imageUrlLandscape || post.bannerR2Url || null,
      post.imageUrlPortrait || null,
    ]
  );
}

async function getAllUserEmails() {
  const emails: string[] = [];
  try {
    const rows = await queryD1('SELECT email FROM users');
    rows.forEach((r) => {
      if (r.email) emails.push(r.email);
    });
  } catch (err) {
    console.error('Failed to fetch user emails from D1:', err);
  }
  return emails;
}

function cleanJsonResponse(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith('```')) {
    const match = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (match) cleaned = match[1].trim();
  }
  
  const openBraces = (cleaned.match(/{/g) || []).length;
  const closeBraces = (cleaned.match(/}/g) || []).length;
  if (openBraces > closeBraces) {
    const missingBraces = openBraces - closeBraces;
    cleaned += '}'.repeat(missingBraces);
  }
  return cleaned;
}

async function generateWithGemini(category: string, recentTitles: string[] = []) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is missing in environment variables.');

  const avoidSection = recentTitles.length > 0
    ? `\nHINDARAN: Jangan membuat artikel dengan judul yang mirip atau sama dengan judul-judul ini yang sudah pernah diterbitkan:\n${recentTitles.slice(0, 20).map((t, i) => `${i + 1}. ${t}`).join('\n')}\n`
    : '';

  const prompt = `Tulis sebuah artikel spiritual mendalam dalam Bahasa Indonesia tentang kategori: "${category}".
Artikel harus minimal 500 kata dengan minimal 4-5 paragraf, ditulis dengan gaya bahasa yang bijaksana, modern-mistis, inspiratif, dan menyentuh hati.
${avoidSection}

ATURAN STRUKTUR & FORMAT HTML KONTEN (PENTING):
1. Konten harus ditulis menggunakan format HTML murni.
2. Setiap paragraf WAJIB dibungkus dengan tag <p>...</p>. JANGAN menggunakan teks kosong atau hanya baris baru tanpa tag <p>.
3. Gunakan tag <h3>...</h3> untuk membagi artikel menjadi beberapa sub-pembahasan.
4. Gunakan tag <strong>...</strong> untuk menekankan kata kunci spiritual atau poin penting.
5. JANGAN mencampur format Markdown (seperti #, ##, ###, **, dll.) di dalam nilai "content". Semua teks tebal dan subjudul harus berupa HTML tag murni (<strong> dan <h3>).
6. Susun paragraf dengan alur pembuka, penjelasan detail/inti wawasan spiritual, dan penutup/refleksi yang indah.

Balas HANYA dengan JSON valid dengan format persis seperti ini:
{
  "title": "Judul Artikel Menarik",
  "excerpt": "Ringkasan pendek artikel sebanyak 1-2 kalimat.",
  "tags": ["Tag1", "Tag2", "Tag3"],
  "content": "Isi artikel lengkap dalam format HTML sesuai aturan di atas..."
}`;

  // Model hierarchy: coba gemini-3.5-flash-lite (stabil, kuota baru), jika gagal fallback ke gemini-2.5-flash
  const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];
  let lastError: any = null;

  for (const model of modelsToTry) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.7,
            },
          }),
        }
      );

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Gemini (${model}) error: ${response.status} - ${errorText}`);
      }

      const data = await response.json();
      const contentText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!contentText) throw new Error(`Gemini (${model}) returned an empty response.`);

      const cleaned = cleanJsonResponse(contentText);
      return JSON.parse(cleaned);
    } catch (err: any) {
      console.warn(`[Gemini] Model ${model} failed: ${err.message}. Trying next model...`);
      lastError = err;
    }
  }

  throw lastError || new Error('All Gemini models failed.');
}

async function generateWithGroq(category: string, recentTitles: string[] = []) {
  const keys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_BACKUP].filter(Boolean);
  if (keys.length === 0) throw new Error('Groq API key is missing.');

  const avoidSection = recentTitles.length > 0
    ? `\nHINDARAN: Jangan membuat artikel dengan judul yang mirip atau sama dengan judul-judul ini yang sudah pernah diterbitkan:\n${recentTitles.slice(0, 20).map((t, i) => `${i + 1}. ${t}`).join('\n')}\n`
    : '';

  const prompt = `Tulis sebuah artikel spiritual mendalam dalam Bahasa Indonesia tentang kategori: "${category}".
Artikel harus minimal 500 kata dengan minimal 4-5 paragraf, ditulis dengan gaya bahasa yang bijaksana, modern-mistis, inspiratif, dan menyentuh hati.
${avoidSection}

ATURAN STRUKTUR & FORMAT HTML KONTEN (PENTING):
1. Konten harus ditulis menggunakan format HTML murni.
2. Setiap paragraf WAJIB dibungkus dengan tag <p>...</p>. JANGAN menggunakan teks kosong atau hanya baris baru tanpa tag <p>.
3. Gunakan tag <h3>...</h3> untuk membagi artikel menjadi beberapa sub-pembahasan.
4. Gunakan tag <strong>...</strong> untuk menekankan kata kunci spiritual atau poin penting.
5. JANGAN mencampur format Markdown (seperti #, ##, ###, **, dll.) di dalam nilai "content". Semua teks tebal dan subjudul harus berupa HTML tag murni (<strong> dan <h3>).
6. Susun paragraf dengan alur pembuka, penjelasan detail/inti wawasan spiritual, dan penutup/refleksi yang indah.

Balas HANYA dengan JSON valid dengan format persis seperti ini:
{
  "title": "Judul Artikel Menarik",
  "excerpt": "Ringkasan pendek artikel sebanyak 1-2 kalimat.",
  "tags": ["Tag1", "Tag2", "Tag3"],
  "content": "Isi artikel lengkap dalam format HTML sesuai aturan di atas..."
}`;

  let lastError: any = null;
  const groqModels = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

  for (const apiKey of keys) {
    for (const model of groqModels) {
      try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'system',
                content: 'Anda adalah asisten AI spiritual yang membalas HANYA dengan format JSON valid.',
              },
              { role: 'user', content: prompt },
            ],
            temperature: 0.7,
            max_tokens: 2200,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Groq (${model}) error: ${response.status} - ${errorText}`);
        }

        const data = await response.json();
        const contentText = data.choices?.[0]?.message?.content;
        if (!contentText) throw new Error(`Groq (${model}) returned an empty response.`);

        const cleaned = cleanJsonResponse(contentText);
        return JSON.parse(cleaned);
      } catch (err: any) {
        console.warn(`Groq key with model ${model} failed: ${err.message}. Trying next...`);
        lastError = err;
      }
    }
  }

  throw lastError || new Error('All Groq keys failed.');
}

async function generateWithOpenRouter(category: string, recentTitles: string[] = []) {
  const keys = [
    process.env.DEEPSEEK_API_KEY,
    process.env.OPENROUTER_API_KEY,
    process.env.OPENROUTER_API_KEY_BACKUP,
  ].filter(Boolean);
  if (keys.length === 0) throw new Error('OpenRouter API key is missing.');

  const avoidSection = recentTitles.length > 0
    ? `\nHINDARAN: Jangan membuat artikel dengan judul yang mirip atau sama dengan judul-judul ini yang sudah pernah diterbitkan:\n${recentTitles.slice(0, 20).map((t, i) => `${i + 1}. ${t}`).join('\n')}\n`
    : '';

  const prompt = `Tulis sebuah artikel spiritual mendalam dalam Bahasa Indonesia tentang kategori: "${category}".
Artikel harus minimal 500 kata dengan minimal 4-5 paragraf, ditulis dengan gaya bahasa yang bijaksana, modern-mistis, inspiratif, dan menyentuh hati.
${avoidSection}

ATURAN STRUKTUR & FORMAT HTML KONTEN (PENTING):
1. Konten harus ditulis menggunakan format HTML murni.
2. Setiap paragraf WAJIB dibungkus dengan tag <p>...</p>. JANGAN menggunakan teks kosong atau hanya baris baru tanpa tag <p>.
3. Gunakan tag <h3>...</h3> untuk membagi artikel menjadi beberapa sub-pembahasan.
4. Gunakan tag <strong>...</strong> untuk menekankan kata kunci spiritual atau poin penting.
5. JANGAN mencampur format Markdown (seperti #, ##, ###, **, dll.) di dalam nilai "content". Semua teks tebal dan subjudul harus berupa HTML tag murni (<strong> dan <h3>).
6. Susun paragraf dengan alur pembuka, penjelasan detail/inti wawasan spiritual, dan penutup/refleksi yang indah.

Balas HANYA dengan JSON valid dengan format persis seperti ini:
{
  "title": "Judul Artikel Menarik",
  "excerpt": "Ringkasan pendek artikel sebanyak 1-2 kalimat.",
  "tags": ["Tag1", "Tag2", "Tag3"],
  "content": "Isi artikel lengkap dalam format HTML sesuai aturan di atas..."
}`;

  let lastError: any = null;
  const openRouterModels = [
    'google/gemini-2.0-flash-lite-001',
    'meta-llama/llama-3.3-70b-instruct:free',
    'google/gemini-2.5-flash',
  ];

  for (const apiKey of keys) {
    for (const model of openRouterModels) {
      try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': 'https://www.indigoblueprint.my.id',
          },
          body: JSON.stringify({
            model,
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'system',
                content: 'Anda adalah asisten AI spiritual yang membalas HANYA dengan format JSON valid.',
              },
              { role: 'user', content: prompt },
            ],
            temperature: 0.7,
            max_tokens: 1500,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`OpenRouter (${model}) error: ${response.status} - ${errorText}`);
        }

        const data = await response.json();
        const contentText = data.choices?.[0]?.message?.content;
        if (!contentText) throw new Error(`OpenRouter (${model}) returned an empty response.`);

        const cleaned = cleanJsonResponse(contentText);
        return JSON.parse(cleaned);
      } catch (err: any) {
        console.warn(`OpenRouter model ${model} failed: ${err.message}. Trying next model...`);
        lastError = err;
      }
    }
  }

  throw lastError || new Error('All OpenRouter keys failed.');
}

export async function GET(request: Request) {
  return handleRequest(request);
}

export async function POST(request: Request) {
  return handleRequest(request);
}

async function handleRequest(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const isManual = searchParams.get('manual') === 'true';

    // 🔐 Security: Validate cron secret (skip for Vercel internal cron)
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret) {
      const providedSecret = request.headers.get('x-cron-secret') || searchParams.get('secret');
      const authHeader = request.headers.get('authorization');
      const isVercelCron = authHeader === `Bearer ${cronSecret}`;
      const isCronJobOrg = providedSecret === cronSecret;

      // Allow Firebase Bearer tokens from the admin panel
      // Firebase ID tokens are JWT strings (3 dot-separated base64 segments), much longer than CRON_SECRET
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const isFirebaseToken = bearerToken.length > 100 && bearerToken.split('.').length === 3;

      if (!isVercelCron && !isCronJobOrg && !isFirebaseToken) {
        // Allow localhost for dev
        const host = request.headers.get('host') || '';
        if (!host.includes('localhost') && !host.includes('127.0.0.1')) {
          return NextResponse.json({ error: 'Unauthorized: provide x-cron-secret header or ?secret=... param' }, { status: 401 });
        }
      }
    }

    // 1. Check if auto-blog is enabled
    const settings = await getAutoBlogSettings();
    const isEnabled = settings ? settings.enabled !== false : true;

    if (!isEnabled && !isManual) {
      return NextResponse.json({
        success: true,
        skipped: true,
        message: 'Otomatisasi generator artikel dinonaktifkan (disabled) di D1 settings.',
      });
    }

    // 2. Determine Subtopic & 6 Pillar Category — rotasi berurutan sub-topik (Wuku, Bazi, Human Design, Chakra, dll)
    const { subtopic: subtopicTarget, pillar: selectedCategory } = await getNextSubtopicByRotation();
    console.log(`📌 Cron Subtopic Target: "${subtopicTarget}" -> Pillar Category: "${selectedCategory}"`);

    // 2b. Ambil judul artikel terbaru untuk anti-duplikasi
    const recentTitles = await getRecentTitles();

    // 3. AI Generation - 5-attempt retry loop untuk memastikan judul unik & tidak mirip (>70%)
    let articleData: { title: string; excerpt: string; content: string } | null = null;
    let providerUsed = 'Gemini (gemini-2.5-flash)';
    let errorLog = '';

    let attempt = 0;
    const maxAttempts = 5;
    let titleIsValid = false;

    while (attempt < maxAttempts && !titleIsValid) {
      attempt++;
      console.log(`[AI Generation] Attempt ${attempt}/${maxAttempts} for subtopic "${subtopicTarget}" (${selectedCategory})...`);

      // Try 1: Google Gemini (Direct API Key - fast & free)
      try {
        articleData = await generateWithGemini(subtopicTarget, recentTitles);
        providerUsed = 'Google Gemini (gemini-2.5-flash)';
      } catch (geminiErr: any) {
        console.warn(`Attempt ${attempt} Gemini failed: ${geminiErr.message}. Attempting Groq...`);
        errorLog += `Attempt ${attempt} Gemini Error: ${geminiErr.message}. `;
        // Try 2: Groq
        try {
          articleData = await generateWithGroq(subtopicTarget, recentTitles);
          providerUsed = 'Groq (Compound)';
        } catch (groqErr: any) {
          console.warn(`Attempt ${attempt} Groq failed: ${groqErr.message}. Attempting OpenRouter...`);
          errorLog += `Attempt ${attempt} Groq Error: ${groqErr.message}. `;
          // Try 3: OpenRouter
          try {
            articleData = await generateWithOpenRouter(subtopicTarget, recentTitles);
            providerUsed = 'OpenRouter (Gemini 2.5 Flash)';
          } catch (openrouterErr: any) {
            console.error(`Attempt ${attempt} OpenRouter failed: ${openrouterErr.message}`);
            errorLog += `Attempt ${attempt} OpenRouter Error: ${openrouterErr.message}. `;
          }
        }
      }

      if (articleData && articleData.title && articleData.content) {
        const titleCandidate = articleData.title.trim();
        const isDup = checkDuplicateTitle(titleCandidate, recentTitles);
        const isSim = checkSimilarTitle(titleCandidate, recentTitles, 0.70);

        if (!isDup && !isSim) {
          titleIsValid = true;
          console.log(`✅ Unique title generated on attempt ${attempt}: "${titleCandidate}"`);
        } else {
          console.warn(`⚠️ Title candidate "${titleCandidate}" is duplicate or too similar (>70%). Retrying...`);
          recentTitles.push(titleCandidate); // Tambahkan ke daftar hindaran untuk iterasi berikutnya
        }
      }
    }

    if (!titleIsValid || !articleData || !articleData.title || !articleData.content) {
      const failMessage = `Gagal menghasilkan judul artikel yang unik & relevan setelah ${maxAttempts} kali percobaan. Log: ${errorLog}`;
      console.error(failMessage);
      return NextResponse.json({ error: failMessage }, { status: 422 });
    }

    // 4. Save to D1 & R2
    const id = generateId();

    // Rotasi warna banner per-artikel
    const bgRows = await queryD1<{ value: string }>('SELECT value FROM settings WHERE key = ?', ['cron_last_bg']);
    const lastBg = parseInt(bgRows[0]?.value || '0', 10);
    const nextBg = (lastBg % 7) + 1; // siklus 1-7
    const bg = String(nextBg);
    await executeD1(
      `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['cron_last_bg', String(nextBg)]
    );
    const icon = '✨';

    // 🎨 Generate AI Banner Images (Pollinations turbo) secara sinkron sebelum simpan
    let banners = { imageUrlLandscape: null as string | null, imageUrlPortrait: null as string | null };
    try {
      console.log(`🎨 [Cron] Generating AI banner for "${articleData.title.trim()}"...`);
      banners = await generateAndUploadArticleBanners(
        id,
        articleData.title.trim(),
        subtopicTarget,
        articleData.excerpt,
        articleData.content
      );
    } catch (bannerErr: any) {
      console.warn('⚠️ [Cron] Primary banner generation failed, will proceed with article saving:', bannerErr?.message || bannerErr);
    }

    const bannerR2Url = banners.imageUrlLandscape || banners.imageUrlPortrait || null;

    // Set 6 Pillar Category + Subtopic Tag
    const blogPost = {
      title: articleData.title.trim(),
      excerpt: (articleData.excerpt || '').trim() || articleData.title.trim().slice(0, 100),
      category: selectedCategory,
      content: articleData.content,
      tags: [subtopicTarget, selectedCategory, 'Spiritual'],
      icon,
      bg,
      generatorSource: providerUsed,
      bannerR2Url,
      imageUrlLandscape: banners.imageUrlLandscape || bannerR2Url,
      imageUrlPortrait: banners.imageUrlPortrait || bannerR2Url,
    };

    await saveBlogPost(id, blogPost);

    // Simpan sub-topik terakhir untuk rotasi berikutnya
    await saveLastSubtopic(subtopicTarget);

    // Background retry jika percobaan awal belum menghasilkan banner (misal temporary 402 cooldown)
    if (!bannerR2Url) {
      try {
        const { getCloudflareContext } = await import('@opennextjs/cloudflare');
        const cf = await getCloudflareContext({ async: true });
        if (cf?.ctx?.waitUntil) {
          cf.ctx.waitUntil(
            (async () => {
              try {
                console.log(`⏳ [Retry Banner BG] Waiting 48s cooldown for article ${id}...`);
                await new Promise((r) => setTimeout(r, 48000));
                const retryBanners = await generateAndUploadArticleBanners(
                  id,
                  articleData.title.trim(),
                  subtopicTarget,
                  articleData.excerpt,
                  articleData.content
                );
                const lUrl = retryBanners.imageUrlLandscape;
                const pUrl = retryBanners.imageUrlPortrait;
                const bUrl = lUrl || pUrl;
                if (bUrl) {
                  await executeD1(
                    `UPDATE blogs SET bannerR2Url = ?, imageUrlLandscape = ?, imageUrlPortrait = ? WHERE id = ?`,
                    [bUrl, lUrl, pUrl, id]
                  );
                  console.log(`✅ [Retry Banner BG] Updated banner for article ${id}: ${lUrl}`);
                }
              } catch (e: any) {
                console.error(`❌ [Retry Banner BG] Failed for article ${id}:`, e?.message);
              }
            })()
          );
        }
      } catch {
        // Non-critical background retry fallback
      }
    }

    // 5. Distribution & Fast SEO Indexing (Newsletter, Facebook, Telegram, Google & IndexNow Ping)
    const emails = await getAllUserEmails();
    const bannerUrl = `https://www.indigoblueprint.my.id/api/admin/generate-image?title=${encodeURIComponent(
      blogPost.title
    )}&description=${encodeURIComponent(blogPost.excerpt)}&icon=${encodeURIComponent(icon)}&bg=${bg}`;

    let resendSentCount = 0;
    let fbStatus = 'Skipped';

    const [newsletterRes, fbRes] = await Promise.allSettled([
      // Task 1: Newsletter Blast via Resend
      (async () => {
        if (emails.length > 0) {
          const resendResult = await sendBulkNewsletter(emails, {
            articleTitle: blogPost.title,
            articleExcerpt: blogPost.excerpt,
            articleId: id,
            category: selectedCategory,
            bannerUrl,
            icon,
          });
          console.log(`[Newsletter Blast] Resend dikirim ke ${resendResult.sent} email (${resendResult.failed} gagal).`);
          return resendResult.sent;
        }
        return 0;
      })(),
      // Task 2: Share to Facebook Page
      (async () => {
        try {
          const fbRes = await shareToFacebookPage({
            title: blogPost.title,
            excerpt: blogPost.excerpt,
            bannerUrl,
            articleId: id,
          });
          return fbRes.success ? 'Success' : `Failed: ${fbRes.error}`;
        } catch (fbErr: any) {
          return `Error: ${fbErr.message}`;
        }
      })(),
      // Task 3: Fast SEO Indexing Ping (Google Sitemap & IndexNow Protocol)
      pingFastIndexing(id),
    ]);

    resendSentCount = newsletterRes.status === 'fulfilled' ? newsletterRes.value : 0;
    fbStatus = fbRes.status === 'fulfilled' ? fbRes.value : `Error: ${fbRes.reason}`;

    // Task 4: Telegram Report
    try {
      await sendTelegramReport({
        title: blogPost.title,
        category: selectedCategory,
        fbStatus,
        newsletterCount: emails.length,
        articleId: id,
      });
    } catch (tgErr) {
      console.error('Telegram report failed:', tgErr);
    }

    return NextResponse.json({
      success: true,
      id,
      category: selectedCategory,
      title: blogPost.title,
      provider: providerUsed,
      newsletterBlastedCount: emails.length,
      facebookStatus: fbStatus,
      message: 'Artikel berhasil digenerate, disimpan ke D1/R2, dipublish ke Facebook/Telegram, dan newsletter didistribusikan.',
    });
  } catch (error: any) {
    console.error('Error in generate-blog API:', error);
    return NextResponse.json({
      error: error.message || 'Gagal memproses generator blog.',
      stack: error.stack,
    }, { status: 500 });
  }
}
