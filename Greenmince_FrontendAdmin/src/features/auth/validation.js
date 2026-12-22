import { z } from 'zod';

export const adminPasswordSchema = z
  .string()
  .refine(
    (value) => Array.from(value).length >= 15 && new TextEncoder().encode(value).length <= 72,
    'Use at least 15 characters and no more than 72 UTF-8 bytes.',
  );

export const otpSchema = z.string().regex(/^\d{6}$/u, 'Enter all six digits.');

export function validateEmail(value) {
  return z.string().trim().email().max(254).safeParse(value).success;
}
