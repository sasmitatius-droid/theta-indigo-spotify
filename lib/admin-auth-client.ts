import type { User } from 'firebase/auth';
import {
  type AdminPermissions,
  DEFAULT_LIMITED_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
} from '@/lib/admin-permissions';

export const SUPER_ADMIN_EMAILS = [
  'tiuss168@gmail.com',
  'creativecortex168@gmail.com',
  'admin@example.com',
];

export function isSuperAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return SUPER_ADMIN_EMAILS.includes(email.toLowerCase());
}

export async function ensureSuperAdminSetup(user: User): Promise<void> {
  if (!user.email || !isSuperAdminEmail(user.email)) return;

  try {
    const token = await (user as any).getIdToken();
    await fetch('/api/admin/setup-superadmin', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (err) {
    console.error('Failed to sync super admin setup to D1:', err);
  }
}

export async function resolveAdminAccess(
  user: User,
): Promise<{ allowed: boolean; permissions: AdminPermissions; error?: string }> {
  if (!user.email) {
    return { allowed: false, permissions: DEFAULT_LIMITED_PERMISSIONS };
  }

  // Instant client authorization for known super admins
  if (isSuperAdminEmail(user.email)) {
    return { allowed: true, permissions: FULL_ADMIN_PERMISSIONS };
  }

  try {
    const token = await user.getIdToken();
    const res = await fetch('/api/admin/verify', {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) throw new Error('API failed');
    const data = await res.json();
    return {
      allowed: Boolean(data.allowed),
      permissions: data.allowed ? FULL_ADMIN_PERMISSIONS : DEFAULT_LIMITED_PERMISSIONS,
    };
  } catch (err: any) {
    console.error('Client-side resolveAdminAccess error:', err);
    return { allowed: false, permissions: DEFAULT_LIMITED_PERMISSIONS, error: err.message };
  }
}
