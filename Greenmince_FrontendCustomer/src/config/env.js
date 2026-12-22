import { z } from 'zod';

const apiUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (
      (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
      !url.username &&
      !url.password
    );
  }, 'Use HTTPS, or HTTP only for a loopback development API URL');

export function parseApiBaseUrl(rawUrl) {
  if (!rawUrl)
    throw new Error('VITE_API_BASE_URL is required. Copy .env.example for local development.');
  const parsedUrl = apiUrlSchema.safeParse(rawUrl);
  if (!parsedUrl.success)
    throw new Error(`Invalid VITE_API_BASE_URL: ${parsedUrl.error.issues[0].message}`);
  return parsedUrl.data.replace(/\/$/, '');
}

export function parseGoogleClientId(rawClientId) {
  if (rawClientId === undefined || rawClientId === '') return undefined;
  return /^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(rawClientId)
    ? rawClientId
    : undefined;
}

const configuredUrl = import.meta.env.VITE_API_BASE_URL;
const localDevelopmentDefault =
  import.meta.env.MODE === 'production' ? undefined : 'http://localhost:5000';
export const apiBaseUrl = parseApiBaseUrl(configuredUrl ?? localDevelopmentDefault);
export const googleClientId = parseGoogleClientId(import.meta.env.VITE_GOOGLE_CLIENT_ID);
