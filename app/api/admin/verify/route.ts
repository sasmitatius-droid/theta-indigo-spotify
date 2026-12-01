import { NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/lib/ensure-admin';
import { verifyTurnstileToken } from '@/lib/turnstile';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    return NextResponse.json({ allowed: auth.allowed });
  } catch (error: any) {
    console.error('GET /api/admin/verify error:', error);
    return NextResponse.json({ allowed: false, error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAdminRequest(request);
    if (!auth.allowed) {
      return NextResponse.json({ allowed: false, error: 'Akses admin ditolak.' }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as { turnstileToken?: unknown };
    const ts = await verifyTurnstileToken({
      token: body.turnstileToken,
      expectedAction: 'admin',
      request,
    });

    if (!ts.ok) {
      return NextResponse.json(
        { allowed: false, turnstileOk: false, error: ts.error || 'Verifikasi Turnstile gagal.' },
        { status: 403 }
      );
    }

    return NextResponse.json({ allowed: true, turnstileOk: true });
  } catch (error: any) {
    console.error('POST /api/admin/verify error:', error);
    return NextResponse.json({ allowed: false, error: error.message }, { status: 500 });
  }
}
