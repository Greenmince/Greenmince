import { apiBaseUrl } from '../config/env.js';

export function resolveSafeMediaUrl(image) {
  const candidate = image?.url;
  if (typeof candidate !== 'string' || candidate.length === 0) return null;

  try {
    const apiOrigin = new URL(apiBaseUrl).origin;
    const resolved = new URL(candidate, apiBaseUrl);
    if (resolved.protocol !== 'https:' && resolved.origin !== apiOrigin) return null;
    if (resolved.origin !== apiOrigin || resolved.username || resolved.password) return null;
    return resolved.href;
  } catch {
    return null;
  }
}
