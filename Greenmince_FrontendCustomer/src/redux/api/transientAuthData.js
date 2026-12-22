let sequence = 0;
const values = new Map();
const MAX_TRANSIENT_VALUES = 64;
const TRANSIENT_TTL_MS = 5 * 60 * 1000;
let cleanupTimer;

function removeExpiredValues(now = Date.now()) {
  for (const [key, entry] of values) {
    if (entry.expiresAt <= now) values.delete(key);
  }
}

function scheduleCleanup() {
  if (cleanupTimer) clearTimeout(cleanupTimer);
  cleanupTimer = undefined;
  if (values.size === 0) return;
  const nextExpiry = Math.min(...Array.from(values.values(), (entry) => entry.expiresAt));
  cleanupTimer = setTimeout(
    () => {
      removeExpiredValues();
      scheduleCleanup();
    },
    Math.max(0, nextExpiry - Date.now()),
  );
  cleanupTimer.unref?.();
}

export function keepTransientAuthData(value) {
  removeExpiredValues();
  while (values.size >= MAX_TRANSIENT_VALUES) {
    values.delete(values.keys().next().value);
  }
  sequence += 1;
  const key = `auth-${sequence}`;
  values.set(key, { value, expiresAt: Date.now() + TRANSIENT_TTL_MS });
  scheduleCleanup();
  return key;
}

export function takeTransientAuthData(key) {
  removeExpiredValues();
  const entry = values.get(key);
  values.delete(key);
  scheduleCleanup();
  return entry?.value;
}

export function transientAuthDataCount() {
  removeExpiredValues();
  return values.size;
}
