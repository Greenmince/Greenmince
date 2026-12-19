import { performance } from 'node:perf_hooks';
import { getSafeErrorName } from '../../config/logger.js';

export const RESERVATION_EXPIRY_INTERVAL_MS = 60_000;
export const RESERVATION_EXPIRY_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 100;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function createReservationExpiryRunner({
  processDuePurchases,
  logger,
  intervalMs = RESERVATION_EXPIRY_INTERVAL_MS,
  batchSize = RESERVATION_EXPIRY_BATCH_SIZE,
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  monotonicNow = () => performance.now(),
} = {}) {
  if (typeof processDuePurchases !== 'function')
    throw new TypeError('A checkout purchase-expiry processor is required.');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > MAX_INTERVAL_MS)
    throw new RangeError('Reservation-expiry interval must be between 1 and 86400000 ms.');
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE)
    throw new RangeError('Reservation-expiry batch size must be between 1 and 100.');
  if (typeof scheduleTimeout !== 'function' || typeof cancelTimeout !== 'function')
    throw new TypeError('Reservation-expiry timer dependencies must be functions.');

  let started = false;
  let stopped = false;
  let timer;
  let inFlight;

  function scheduleNext() {
    if (stopped || timer) return;
    timer = scheduleTimeout(() => {
      timer = undefined;
      void runCycle();
    }, intervalMs);
    timer?.unref?.();
  }

  async function runCycle() {
    if (stopped || inFlight) return inFlight;
    const startedAt = monotonicNow();
    const cycle = (async () => {
      try {
        const result = await processDuePurchases({ batchSize });
        if ((result?.processedPurchases ?? 0) > 0) {
          const outcomes = {};
          for (const item of result.results ?? [])
            outcomes[item.outcome] = (outcomes[item.outcome] ?? 0) + 1;
          logger?.info(
            {
              event: 'reservation_expiry.cycle_completed',
              processedPurchases: result.processedPurchases,
              outcomes,
              durationMs: Math.max(0, monotonicNow() - startedAt),
            },
            'Reservation-expiry cycle completed',
          );
        }
      } catch (error) {
        logger?.error(
          {
            event: 'reservation_expiry.cycle_failed',
            errorName: getSafeErrorName(error),
            durationMs: Math.max(0, monotonicNow() - startedAt),
          },
          'Reservation-expiry cycle failed',
        );
      }
    })();
    inFlight = cycle;
    try {
      await cycle;
    } finally {
      if (inFlight === cycle) inFlight = undefined;
      if (!stopped) scheduleNext();
    }
  }

  return Object.freeze({
    start() {
      if (started || stopped) return false;
      started = true;
      void runCycle();
      return true;
    },
    stop() {
      stopped = true;
      if (timer !== undefined) {
        cancelTimeout(timer);
        timer = undefined;
      }
      return inFlight ?? Promise.resolve();
    },
  });
}
