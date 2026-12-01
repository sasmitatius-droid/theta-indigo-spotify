/**
 * Server-side Cloudflare Turnstile verification helper.
 * Follows the canonical siteverify contract:
 * - Validates token shape (non-empty string, <= 2048 chars)
 * - Calls https://challenges.cloudflare.com/turnstile/v0/siteverify
 * - Enforces success === true, expected action, and approved hostname
 */

export interface VerifyTurnstileParams {
  token: unknown;
  expectedAction: string;
  request?: Request;
}

export interface VerifyTurnstileResult {
  ok: boolean;
  error?: string;
  hostname?: string;
  action?: string;
}

function getAllowedHostnames(): Set<string> {
  const configured = (process.env.TURNSTILE_HOSTNAMES ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  if (configured.length > 0) {
    return new Set(configured);
  }

  // Fallback defaults: never allow localhost in production unless explicitly configured
  if (process.env.NODE_ENV !== 'production') {
    return new Set(['localhost', '127.0.0.1', 'www.indigoblueprint.my.id', 'indigoblueprint.my.id']);
  }

  return new Set(['www.indigoblueprint.my.id', 'indigoblueprint.my.id']);
}

function getClientIp(request?: Request): string {
  if (!request) return '';
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return '';
}

export async function verifyTurnstileToken({
  token,
  expectedAction,
  request,
}: VerifyTurnstileParams): Promise<VerifyTurnstileResult> {
  const secret = (process.env.TURNSTILE_SECRET || '').trim();
  const expectedHostnames = getAllowedHostnames();

  if (!secret) {
    console.error('TURNSTILE_SECRET is not configured');
    return { ok: false, error: 'Turnstile secret not configured.' };
  }

  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return { ok: false, error: 'Token verifikasi keamanan tidak valid atau kosong.' };
  }

  if (expectedHostnames.size === 0) {
    return { ok: false, error: 'Allowed Turnstile hostnames not configured.' };
  }

  const body = new URLSearchParams({
    secret,
    response: token,
  });

  const remoteip = getClientIp(request);
  if (remoteip) {
    body.set('remoteip', remoteip);
  }

  let data: {
    success?: boolean;
    action?: string;
    hostname?: string;
    'error-codes'?: string[];
  };

  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body,
    });

    if (!res.ok) {
      return { ok: false, error: `Siteverify HTTP ${res.status}` };
    }

    data = (await res.json()) as typeof data;
  } catch (err) {
    console.error('Turnstile siteverify error:', err);
    return { ok: false, error: 'Gagal menghubungi server verifikasi Turnstile.' };
  }

  const hostname = (data.hostname || '').toLowerCase();

  if (!data.success) {
    return {
      ok: false,
      error: `Verifikasi keamanan gagal (${(data['error-codes'] || []).join(', ') || 'invalid-token'}).`,
    };
  }

  if (data.action !== expectedAction) {
    return {
      ok: false,
      error: 'Aksi verifikasi keamanan tidak sesuai.',
      action: data.action,
      hostname,
    };
  }

  if (!expectedHostnames.has(hostname)) {
    return {
      ok: false,
      error: `Hostname tidak diizinkan (${hostname || 'unknown'}).`,
      hostname,
    };
  }

  return { ok: true, hostname, action: data.action };
}
