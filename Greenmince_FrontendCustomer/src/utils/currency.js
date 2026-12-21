const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

export function formatPaiseAsInr(value) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return inrFormatter.format(value / 100);
}
