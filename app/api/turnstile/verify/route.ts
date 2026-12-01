import { NextResponse } from 'next/server';
import { verifyTurnstileToken } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

const ALLOWED_ACTIONS = new Set(['auth', 'admin', 'chat']);

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      token?: unknown;
      action?: string;
    };

    const action = typeof body.action === 'string' && ALLOWED_ACTIONS.has(body.action)
      ? body.action
      : 'auth';

    const result = await verifyTurnstileToken({
      token: body.token,
      expectedAction: action,
      request,
    });

    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error || 'Verifikasi keamanan gagal.' },
        { status: 403 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Verifikasi keamanan gagal.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
