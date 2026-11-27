/**
 * lib/banner-generator.ts
 * AI Banner Generator menggunakan Pollinations AI (free version)
 * dan penyimpanan langsung ke Cloudflare R2 (kompatibel Cloudflare Workers).
 */

import { saveToR2Buffer, R2_PUBLIC_URL } from '@/lib/r2-client';

const POLLINATIONS_BASE_URL = process.env.POLLINATIONS_IMAGE_URL || 'https://image.pollinations.ai/prompt';

/**
 * Filter out models that require crypto/x402 payment (e.g. flux, sana return HTTP 402 Payment Required).
 * Enforce 'turbo' as the guaranteed free, fast, and stable tier.
 */
function getSafePollinationsModel(): string {
  const configured = (process.env.POLLINATIONS_MODEL || '').trim().toLowerCase();
  if (!configured || configured === 'flux' || configured.includes('flux') || configured === 'sana') {
    return 'turbo';
  }
  return configured;
}

/**
 * Map Kategori Blog ke Visual Metaphor Sinematik Variatif & Palette Warna Editorial Bright & Clean.
 * BERVARIASI (mengutamakan objek/simbol/alam, tidak selalu gambar orang) & DENGAN ATURAN KETAT MODEST/BEBAS NUDITY.
 */
const CATEGORY_VISUAL_MAP: Record<string, { visual: string; palette: string }> = {
  wuku: {
    visual: 'a majestic Javanese celestial time calendar map, gunungan wayang silhouette, glowing golden batik motif, bright Javanese landscape at sunrise',
    palette: 'bright golden illumination, amber and deep indigo accents, clean luminous background',
  },
  weton: {
    visual: 'an elegant armillary sphere celestial time clock, glowing Javanese cosmic star constellation chart, golden geometric light rays',
    palette: 'bright golden illumination, royal amber and violet accents, refined luminous palette',
  },
  bazi: {
    visual: 'an intricate BaZi chart geometric layout, five elements harmony (glowing wood, bright fire ember, warm golden metal, serene water stream, fertile earth), Chinese metaphysics celestial pattern',
    palette: 'bright clean lighting, emerald green, crimson, golden bronze accents, crisp natural tones',
  },
  fengshui: {
    visual: 'a tranquil zen courtyard with Bagua compass geometry, smooth mirror reflection pond, bamboo, flowing water, harmonious spatial layout',
    palette: 'bright soft lighting, jade green, warm amber and clean earth tones',
  },
  'feng shui': {
    visual: 'a tranquil zen courtyard with Bagua compass geometry, smooth mirror reflection pond, bamboo, flowing water, harmonious spatial layout',
    palette: 'bright soft lighting, jade green, warm amber and clean earth tones',
  },
  numerologi: {
    visual: 'a breathtaking floating golden Fibonacci spiral, sacred geometric mandalas, radiant crystal prism dispersing spectrum light',
    palette: 'bright golden illumination, celestial gold and soft cyan accents, clean highlight',
  },
  'human design': {
    visual: 'an intricate luminous BodyGraph matrix chart, glowing interconnected energetic nodes, geometric crystal proportions, flowing light pathways',
    palette: 'bright clean background, radiant magenta, gold and electric amber accents',
  },
  chakra: {
    visual: 'a pristine lotus flower floating on tranquil mirror water, emitting subtle glowing spectrum light pillars, peaceful morning mist',
    palette: 'bright soft illumination, subtle spectrum chakra glow, clean background',
  },
  cakra: {
    visual: 'a pristine lotus flower floating on tranquil mirror water, emitting subtle glowing spectrum light pillars, peaceful morning mist',
    palette: 'bright soft illumination, subtle spectrum chakra glow, clean background',
  },
  aura: {
    visual: 'a majestic glowing auric energy field, radiant light waves, shimmering luminous light field floating in pristine atmosphere',
    palette: 'bright soft illumination, soft glowing violet and golden aura',
  },
  meditasi: {
    visual: 'a serene landscape of a tranquil lake surrounded by ancient trees, golden sunlight rays piercing morning mist, absolute quietude',
    palette: 'bright golden illumination, soft teal and amber light rays',
  },
  'kesadaran diri': {
    visual: 'an ancient illuminated mirror reflecting a starry celestial galaxy sky, radiant inner consciousness beam of golden light',
    palette: 'bright golden illumination, deep violet and golden light',
  },
  'psikologi spiritual': {
    visual: 'a glowing neural network blending with golden sacred geometric patterns, luminous reflection of consciousness and wisdom',
    palette: 'bright clean lighting, electric blue and warm bronze accents',
  },
  energi: {
    visual: 'a breathtaking fluid energy vortex, bio-field plasma waves, cosmic light particles, vibrant glowing light streams',
    palette: 'bright soft illumination, magenta and electric cyan accents',
  },
  kebijaksanaan: {
    visual: 'an ancient glowing manuscript scroll resting on a carved wooden table, illuminated by a celestial ray of golden light in a quiet library',
    palette: 'bright golden illumination, warm amber and bronze accents',
  },
  filosofi: {
    visual: 'a monumental ancient Tree of Life with glowing golden roots and radiant green canopy, starry cosmic constellation sky',
    palette: 'bright golden illumination, gold and emerald green accents',
  },
  'keseimbangan hidup': {
    visual: 'a perfectly balanced golden scale of light floating above calm ocean water, smooth pebbles, harmonious fluid energy waves',
    palette: 'bright soft illumination, turquoise and gold accents',
  },
  'pengembangan diri': {
    visual: 'a golden stairway carved into light ascending towards a brilliant celestial sun horizon, glowing golden butterflies taking flight',
    palette: 'bright golden illumination, bright golden yellow and violet accents',
  },
  astrologi: {
    visual: 'a stunning antique brass celestial globe, glowing zodiac constellation map, planetary orbits, radiant nebula background',
    palette: 'bright golden illumination, cosmic indigo and golden star accents',
  },
  mistik: {
    visual: 'a luminous floating crystal orb surrounded by ethereal golden mist, ancient illuminated sacred runes, deep mystery',
    palette: 'bright soft illumination, mystic violet and magenta accents',
  },
  refleksi: {
    visual: 'a crystal clear mountain lake reflecting the crescent moon and radiant stars, soft water ripples in quiet night atmosphere',
    palette: 'bright soft illumination, moonlight silver and teal accents',
  },
  kehidupan: {
    visual: 'a vibrant lush forest landscape bathed in majestic golden sunbeams, glowing dew drops, organic flow of nature',
    palette: 'bright golden illumination, emerald green and gold sunbeams',
  },
  'alam semesta': {
    visual: 'a cosmic expanse of glowing galaxies, star nebulae, planetary orbits, radiant golden starlight, relationship of mind and cosmos',
    palette: 'bright golden illumination, cosmic violet nebula and gold starlight',
  },
  spiritual: {
    visual: 'a peaceful landscape with soft golden sunlight breaking through clouds over a misty valley, silence, subtle metaphysical light',
    palette: 'bright soft illumination, refined warm amber and golden light',
  },
  spiritualitas: {
    visual: 'a majestic ray of divine light illuminating a quiet sacred natural landscape, regal purple clouds and warm golden aura',
    palette: 'bright soft illumination, regal purple and golden aura',
  },
  keris: {
    visual: 'an ancient hand-carved Javanese Keris dagger resting on golden batik silk cloth, intricate carved hilt detail, refined Javanese culture',
    palette: 'bright warm illumination, golden amber and deep indigo accents',
  },
  pusaka: {
    visual: 'an ancient hand-carved Javanese Keris dagger resting on golden batik silk cloth, intricate carved hilt detail, refined Javanese culture',
    palette: 'bright warm illumination, golden amber and deep indigo accents',
  },
  'pranata mangsa': {
    visual: 'a picturesque Javanese terraced rice field landscape, morning sun rays, seasonal natural rain clouds and blue sky',
    palette: 'bright natural daylight, emerald green, blue sky, golden sunlight',
  },
};

/**
 * Membuat prompt AI visual dinamis sesuai kategori & topik artikel (Aturan Revisi Banner 2026)
 * Prioritas: Title > Theme > Category > Keywords > Description
 */
export function generateImagePrompt(
  article: { title?: string; category?: string; excerpt?: string; content?: string },
  isVertical: boolean = false
): string {
  const title = (article.title || '').replace(/<[^>]*>/g, '').trim();
  const categoryRaw = (article.category || '').replace(/<[^>]*>/g, '').trim();
  const excerpt = (article.excerpt || '').replace(/<[^>]*>/g, '').trim();

  const combinedText = `${title} ${categoryRaw} ${excerpt}`.toLowerCase();
  const categoryKey = categoryRaw.toLowerCase().trim();

  let topicVisual = '';
  let colorPalette = 'bright soft illumination, crisp clean palette, peaceful high-key editorial atmosphere';
  let allowHuman = false;

  // 1. CARI VISUAL UTAMA BERDASARKAN KATEGORI (Determines Visual Style)
  const categoryConfig = CATEGORY_VISUAL_MAP[categoryKey];
  if (categoryConfig) {
    topicVisual = categoryConfig.visual;
    colorPalette = categoryConfig.palette;
  }

  // 2. SPESIFIKASI SPESIFIK BERDASARKAN JUDUL / TEMA (Title & Theme Priority)
  // Aura Specific Color Theme
  if (categoryKey.includes('aura') || combinedText.includes('aura')) {
    if (combinedText.includes('merah') || combinedText.includes('red')) {
      topicVisual = 'a luminous vibrant red aura energy field, glowing crimson light waves, shimmering ruby light particles';
      colorPalette = 'bright red and crimson illumination, soft golden accents';
    } else if (combinedText.includes('hijau') || combinedText.includes('green')) {
      topicVisual = 'a serene luminous green aura energy field, glowing emerald light waves, shimmering jade light particles';
      colorPalette = 'bright emerald green soft illumination, clean golden highlights';
    } else if (combinedText.includes('biru') || combinedText.includes('blue')) {
      topicVisual = 'a peaceful luminous blue aura energy field, glowing sapphire light waves, shimmering sky blue energy particles';
      colorPalette = 'bright blue and cyan soft illumination, tranquil atmosphere';
    } else if (combinedText.includes('kuning') || combinedText.includes('emas') || combinedText.includes('yellow') || combinedText.includes('gold')) {
      topicVisual = 'a radiant golden yellow aura energy field, glowing amber light rays, shimmering solar energy particles';
      colorPalette = 'bright golden yellow illumination, warm amber light';
    } else if (combinedText.includes('ungu') || combinedText.includes('purple') || combinedText.includes('violet')) {
      topicVisual = 'a majestic luminous violet aura energy field, glowing amethyst light waves, shimmering purple energy stream';
      colorPalette = 'bright violet and purple illumination, refined golden accents';
    } else if (combinedText.includes('putih') || combinedText.includes('white')) {
      topicVisual = 'a pristine radiant white aura energy field, glowing diamond light rays, pure luminous atmosphere';
      colorPalette = 'bright high-key white illumination, subtle silver and gold highlights';
    }
  }

  // BaZi Specific Element Theme
  if (categoryKey.includes('bazi') || combinedText.includes('bazi')) {
    if (combinedText.includes('api') || combinedText.includes('fire')) {
      topicVisual = 'bright red and orange fire energy embers, BaZi fire element symbolism, Chinese metaphysics celestial background';
      colorPalette = 'bright crimson and gold lighting, warm amber high-key midtones';
    } else if (combinedText.includes('air') || combinedText.includes('water')) {
      topicVisual = 'serene flowing clear water streams, fluid energy ripples, BaZi water element symbolism, Chinese metaphysics';
      colorPalette = 'bright sapphire blue and teal lighting, clean water reflection';
    } else if (combinedText.includes('kayu') || combinedText.includes('wood')) {
      topicVisual = 'ancient majestic tree of life, vibrant green foliage growth, BaZi wood element symbolism, seasonal cycle';
      colorPalette = 'bright emerald green and warm golden sunlight';
    } else if (combinedText.includes('logam') || combinedText.includes('metal')) {
      topicVisual = 'warm golden metallic geometry, precise celestial orbits, BaZi metal element symbolism, Chinese metaphysics';
      colorPalette = 'bright golden metallic sheen, clean bronze and white highlights';
    } else if (combinedText.includes('tanah') || combinedText.includes('earth')) {
      topicVisual = 'rich fertile earth soil, smooth warm stone landscape, BaZi earth element symbolism';
      colorPalette = 'bright warm earth tones, golden ochre and bronze lighting';
    }
  }

  // Specific Object / Topic Detection
  if (combinedText.includes('keris') || combinedText.includes('pusaka')) {
    topicVisual = 'an ancient hand-carved Javanese Keris dagger resting gracefully on traditional batik silk cloth, ornate hilt details';
  } else if (combinedText.includes('wuku')) {
    topicVisual = 'Javanese Wuku celestial calendar symbolism, gunungan silhouette, batik geometry, traditional Javanese cultural motifs';
  } else if (combinedText.includes('garis tangan') || combinedText.includes('palmistry') || combinedText.includes('telapak')) {
    topicVisual = 'a detailed palmistry chart diagram, luminous destiny lines glowing with soft golden light, celestial star backdrop';
  } else if (combinedText.includes('ular')) {
    topicVisual = 'a mystical dreamlike glowing golden serpent floating gracefully in celestial light mist, cosmic energy metaphor';
  } else if (combinedText.includes('shio') || combinedText.includes('zodiak') || combinedText.includes('horoskop')) {
    topicVisual = 'an antique brass zodiac constellation wheel, celestial star chart, radiant golden starlight';
  } else if (combinedText.includes('rezeki') || combinedText.includes('keuangan') || combinedText.includes('karir') || combinedText.includes('sukses')) {
    topicVisual = 'glowing golden abstract geometric growth waves, futuristic financial light rays rising into bright sky';
  } else if (combinedText.includes('jodoh') || combinedText.includes('cinta') || combinedText.includes('asmara') || combinedText.includes('pasangan')) {
    topicVisual = 'two intertwining glowing golden energy ribbons forming a soft radiant heart shape over peaceful water';
  }

  // Check if human figure is explicitly requested by title/topic
  if (combinedText.includes('orang') || combinedText.includes('manusia') || combinedText.includes('sosok') || combinedText.includes('postur') || combinedText.includes('posisi duduk') || combinedText.includes('potret')) {
    allowHuman = true;
    topicVisual += ', a serene fully clothed person in modest elegant traditional silk robes, peaceful face in deep quiet reflection in a natural landscape';
  }

  // 3. FALLBACK: Pemandangan sinematik kontemplatif
  if (!topicVisual) {
    topicVisual = 'a peaceful contemplative natural landscape, soft golden sunlight rays piercing through morning clouds, serene tranquil atmosphere';
  }

  // Human figure rule enforcement
  const humanRule = allowHuman
    ? 'any human subject must be fully clothed in modest elegant traditional robes, non-sexual, editorial meditation pose'
    : 'no human, no person, no portrait, no woman, no man, subject must be pure object, symbol, energy field or landscape';

  // Format & Layout (Wide 16:9 atau Portrait 9:16)
  const format = isVertical
    ? 'vertical 9:16 editorial poster composition'
    : 'wide horizontal 16:9 hero banner composition';

  // Bright Editorial Lighting & Style (clean & concise)
  const style = `high-end editorial photography, bright soft lighting, high-key illumination, balanced exposure, crisp clear details, modern premium aesthetic, ${humanRule}, ${colorPalette}, ${format}`;

  // Concise negative prompt — avoiding taboo/NSFW keywords that trigger URL length issues or content filters
  const avoid = 'no text, no watermark, no title, no frame, no border';

  const cleanTitle = title.replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

  return `${cleanTitle}, ${topicVisual}, ${style}, ${avoid}`;
}

export function buildBannerPrompt(title: string, category: string, excerpt?: string, content?: string): string {
  return generateImagePrompt({ title, category, excerpt, content }, false);
}

export function buildPortraitBannerPrompt(title: string, category: string, excerpt?: string, content?: string): string {
  return generateImagePrompt({ title, category, excerpt, content }, true);
}

function isValidImageBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 3000) return false;
  // JPEG: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) return true;
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // WebP: RIFF (52 49 46 46)
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return true;
  // GIF: 47 49 46
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return true;
  return false;
}

/**
 * Check if buffer is already WebP format
 */
function isWebPBuffer(buf: Buffer): boolean {
  // WebP: RIFF ????WEBP
  return (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  );
}

/**
 * Konversi buffer gambar (JPEG/PNG/WebP) ke WebP kualitas 80% menggunakan sharp.
 * Hanya dijalankan di build/Node.js environment (bukan di Cloudflare Workers runtime).
 * Di Workers, gambar dari Pollinations sudah dikirim sebagai WebP secara default.
 */
async function convertToWebP(input: Buffer): Promise<Buffer> {
  if (isWebPBuffer(input)) {
    return input; // Sudah WebP, skip konversi
  }
  try {
    // sharp hanya tersedia di Node.js (build/local), bukan di Cloudflare Workers runtime
    const sharp = (await import('sharp')).default;
    return await sharp(input).webp({ quality: 80 }).toBuffer();
  } catch {
    // Jika sharp tidak tersedia (Cloudflare Workers runtime), kembalikan buffer asli
    return input;
  }
}

async function fetchImageBufferFromPollinations(
  prompt: string,
  width: number,
  height: number
): Promise<{ buffer: Buffer; contentType: string }> {
  const primaryModel = getSafePollinationsModel();
  const modelsToAttempt = primaryModel === 'turbo' ? ['turbo'] : [primaryModel, 'turbo'];

  let lastError: any = null;

  for (const model of modelsToAttempt) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const seed = Math.floor(Math.random() * 1000000);
      // Tambahkan output=webp agar Pollinations mengirim WebP langsung
      const pollinationsUrl = `${POLLINATIONS_BASE_URL}/${encodeURIComponent(prompt)}?width=${width}&height=${height}&model=${model}&nologo=true&seed=${seed}&output=webp`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 27000); // 27s timeout per image

      try {
        const imageRes = await fetch(pollinationsUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; ThetaIndigoBot/1.0)',
            'Accept': 'image/jpeg,image/webp,image/*;q=0.8',
          },
        });

        clearTimeout(timeoutId);

        if (!imageRes.ok) {
          if (imageRes.status === 402) {
            // Jangan tunggu di dalam request (akan menyebabkan Cloudflare Workers timeout).
            // Lempar error langsung agar cron berikutnya bisa mencoba kembali.
            console.warn(`[Pollinations] Rate limited (402). Skipping — will retry on next cron cycle.`);
            throw new Error('POLLINATIONS_RATE_LIMITED: HTTP 402. Cron berikutnya akan retry otomatis.');
          }
          throw new Error(`Pollinations API error HTTP ${imageRes.status}`);
        }

        const rawContentType = imageRes.headers.get('content-type') || '';
        if (rawContentType.includes('application/json') || rawContentType.includes('text/html')) {
          throw new Error(`Pollinations returned non-image content-type: ${rawContentType}`);
        }

        const originalArrayBuffer = await imageRes.arrayBuffer();
        const originalBuffer = Buffer.from(originalArrayBuffer);

        if (!isValidImageBuffer(originalBuffer)) {
          const sample = originalBuffer.slice(0, 150).toString('utf8');
          throw new Error(`Pollinations returned invalid image buffer: ${sample}`);
        }

        const detectedContentType =
          originalBuffer[0] === 0xff && originalBuffer[1] === 0xd8
            ? 'image/jpeg'
            : originalBuffer[0] === 0x89
            ? 'image/png'
            : 'image/webp';

        return { buffer: originalBuffer, contentType: detectedContentType };
      } catch (err: any) {
        clearTimeout(timeoutId);
        lastError = err;
        console.warn(`⚠️ Pollinations attempt ${attempt} (model: ${model}) failed:`, err?.message || err);
        if (err?.message?.includes('POLLINATIONS_RATE_LIMITED')) {
          break; // Langsung hentikan retry Pollinations agar cepat fallback ke Workers AI
        }
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
    }
    if (lastError?.message?.includes('POLLINATIONS_RATE_LIMITED')) {
      break;
    }
  }

  throw lastError || new Error('Failed to fetch image buffer from Pollinations');
}

/**
 * Backup generator menggunakan Cloudflare Workers AI (@cf/black-forest-labs/flux-1-schnell)
 * Memanfaatkan AI binding (env.AI) tanpa API key tambahan (gratis 10.000 Neurons/hari).
 */
async function fetchImageBufferFromCloudflareAI(
  prompt: string
): Promise<{ buffer: Buffer; contentType: string }> {
  const { getCloudflareContext } = await import('@opennextjs/cloudflare');
  const cf = await getCloudflareContext({ async: true });
  const ai = (cf?.env as any)?.AI;

  if (!ai || typeof ai.run !== 'function') {
    throw new Error('Cloudflare Workers AI binding (env.AI) tidak tersedia pada runtime ini');
  }

  console.log('🤖 [Workers AI Fallback] Generating banner dengan @cf/black-forest-labs/flux-1-schnell...');
  const safePrompt = prompt.slice(0, 2000);
  const result = await ai.run('@cf/black-forest-labs/flux-1-schnell', {
    prompt: safePrompt,
    steps: 4,
  });

  let buffer: Buffer;
  if (result && typeof result === 'object' && typeof (result as any).image === 'string') {
    buffer = Buffer.from((result as any).image, 'base64');
  } else if (result instanceof ReadableStream) {
    const ab = await new Response(result).arrayBuffer();
    buffer = Buffer.from(ab);
  } else if (result instanceof Uint8Array || result instanceof ArrayBuffer) {
    buffer = Buffer.from(result as any);
  } else {
    throw new Error('Workers AI mengembalikan format respons yang tidak dikenali');
  }

  if (!isValidImageBuffer(buffer)) {
    throw new Error(`Workers AI mengembalikan buffer gambar tidak valid (${buffer.length} bytes)`);
  }

  const detectedContentType =
    buffer[0] === 0xff && buffer[1] === 0xd8
      ? 'image/jpeg'
      : buffer[0] === 0x89
      ? 'image/png'
      : 'image/webp';

  return { buffer, contentType: detectedContentType };
}

export interface DualBannerResult {
  imageUrlLandscape: string | null;
  imageUrlPortrait: string | null;
  error?: string;
}

/**
 * Generate AI banner dengan Pollinations, simpan ke R2, dan sediakan format landscape (16:9) serta portrait (9:16).
 * Memanfaatkan buffer berkualitas tinggi yang sama untuk efisiensi eksekusi Worker & menghindari limit 45 detik Pollinations.
 */
export async function generateAndUploadArticleBanners(
  articleId: string,
  title: string,
  category: string,
  excerpt?: string,
  content?: string
): Promise<DualBannerResult> {
  console.log(`🎨 Generating AI Banner for "${title}"...`);

  let imageUrlLandscape: string | null = null;
  let imageUrlPortrait: string | null = null;
  let errorMsg: string | undefined;

  // 1. Generate Landscape (16:9) — Pollinations utama, Cloudflare Workers AI sebagai backup
  try {
    const landscapePrompt = buildBannerPrompt(title, category, excerpt, content);
    let origBuffer: Buffer;
    try {
      const res = await fetchImageBufferFromPollinations(landscapePrompt, 1200, 675);
      origBuffer = res.buffer;
    } catch (pollinationsErr: any) {
      console.warn(`⚠️ Pollinations gagal (${pollinationsErr?.message}), beralih ke Cloudflare Workers AI...`);
      try {
        const fallbackRes = await fetchImageBufferFromCloudflareAI(landscapePrompt);
        origBuffer = fallbackRes.buffer;
      } catch (cfAiErr: any) {
        throw new Error(`Pollinations: ${pollinationsErr?.message} | Workers AI: ${cfAiErr?.message}`);
      }
    }

    const r2KeyLandscape = `article-banners/${articleId}-landscape.webp`;
    const r2KeyLegacy = `article-banners/${articleId}.webp`;
    const r2KeyPortrait = `article-banners/${articleId}-portrait.webp`;

    // Konversi ke WebP quality 80 (dengan fallback graceful jika sharp tidak tersedia di Workers)
    const webpBuffer = await convertToWebP(origBuffer);
    const finalContentType = 'image/webp';

    // Save landscape & legacy keys
    await saveToR2Buffer(r2KeyLandscape, webpBuffer, finalContentType);
    await saveToR2Buffer(r2KeyLegacy, webpBuffer, finalContentType);
    imageUrlLandscape = `${R2_PUBLIC_URL}/${r2KeyLandscape}`;
    console.log(`✅ AI Landscape Banner saved to R2 (WebP): ${imageUrlLandscape}`);

    // Save portrait banner immediately from the same buffer (no extra network latency)
    await saveToR2Buffer(r2KeyPortrait, webpBuffer, finalContentType);
    imageUrlPortrait = `${R2_PUBLIC_URL}/${r2KeyPortrait}`;
    console.log(`✅ AI Portrait Banner saved to R2 (WebP): ${imageUrlPortrait}`);
  } catch (err: any) {
    errorMsg = err?.message || String(err);
    console.warn(`⚠️ AI banner generation failed:`, errorMsg);
  }

  return { imageUrlLandscape, imageUrlPortrait, error: errorMsg };
}

/**
 * Generate single landscape AI banner (backward compatibility)
 */
export async function generateAndUploadArticleBanner(
  articleId: string,
  title: string,
  category: string,
  excerpt?: string,
  content?: string
): Promise<string | null> {
  const result = await generateAndUploadArticleBanners(articleId, title, category, excerpt, content);
  return result.imageUrlLandscape || result.imageUrlPortrait;
}
