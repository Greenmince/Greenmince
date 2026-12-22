import { z } from 'zod';

function isApiOrigin(value) {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

const schema = z.object({
  VITE_API_BASE_URL: z
    .string()
    .url()
    .refine(
      isApiOrigin,
      'VITE_API_BASE_URL must be an HTTP(S) origin without credentials, path, query, or fragment.',
    ),
});

export const validateEnvironment = (value) => schema.safeParse(value);

const parsed = validateEnvironment(import.meta.env);
export const envError = parsed.success ? null : parsed.error.issues[0]?.message;
export const apiBaseUrl = parsed.success ? parsed.data.VITE_API_BASE_URL : '';
