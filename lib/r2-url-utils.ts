/**
 * Pure URL utilities for R2 storage (Safe for both Server and Client Components).
 * Contains no AWS SDK or server secret dependencies to prevent browser bundling warnings.
 */

export function normalizeR2Url(url?: string | null): string {
  if (!url) return '';
  if (url.includes('.r2.dev/')) {
    const parts = url.split('.r2.dev/');
    return `/api/r2/${parts[1]}`;
  }
  return url;
}
