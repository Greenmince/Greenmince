export function inrToPaise(input, { min = 1, max = 10_000_000 } = {}) {
  if (typeof input !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/u.test(input)) return null;
  const [rupees, fraction = ''] = input.split('.');
  const paise = BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0') || '0');
  if (paise < BigInt(min) || paise > BigInt(max) || paise > BigInt(Number.MAX_SAFE_INTEGER))
    return null;
  return Number(paise);
}

export function formatPaise(value) {
  if (!Number.isSafeInteger(value) || value < 0) return 'Price unavailable';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(value / 100);
}
