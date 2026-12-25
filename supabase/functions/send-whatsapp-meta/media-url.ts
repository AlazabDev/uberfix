const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document']);

export function isAllowedMediaType(value: unknown): value is 'image' | 'video' | 'audio' | 'document' {
  return typeof value === 'string' && MEDIA_TYPES.has(value);
}

/** رابط https عام فقط: لا عناوين IP ولا أسماء داخلية ولا بيانات دخول أو منافذ خاصة. */
export function isSafePublicMediaUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.')) return false;
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return false;
  if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(host)) return false;
  return /^[a-z0-9.-]+$/.test(host);
}
