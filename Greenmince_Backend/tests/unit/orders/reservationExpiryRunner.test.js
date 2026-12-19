import { describe, expect, it, vi } from 'vitest';
import { createReservationExpiryRunner } from '../../../src/modules/orders/reservationExpiryRunner.js';

function makeScheduler() {
  let nextId = 0;
  const timers = new Map();
  return {
    timers,
    scheduleTimeout: vi.fn((callback, delay) => {
      const timer = { id: ++nextId, callback, delay, unref: vi.fn() };
      timers.set(timer.id, timer);
      return timer;
    }),
    cancelTimeout: vi.fn((timer) => timers.delete(timer.id)),
    runNext() {
      const [id, timer] = timers.entries().next().value ?? [];
      if (!timer) throw new Error('No timer is scheduled.');
      timers.delete(id);
      timer.callback();
      return timer;
    },
  };
}

const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

describe('reservation expiry runner', () => {
  it('does no work before explicit start and forwards the bounded batch size immediately', async () => {
    const scheduler = makeScheduler();
    const processDuePurchases = vi.fn().mockResolvedValue({
      scannedAllocations: 0,
      processedPurchases: 0,
      results: [],
    });
    const runner = createReservationExpiryRunner({ processDuePurchases, ...scheduler });

    expect(processDuePurchases).not.toHaveBeenCalled();
    expect(runner.start()).toBe(true);
    expect(processDuePurchases).toHaveBeenCalledWith({ batchSize: 100 });
    await runner.stop();
    expect(scheduler.timers.size).toBe(0);
  });

  it('is single-use, prevents overlapping starts, and schedules from completion', async () => {
    const scheduler = makeScheduler();
    let finishFirst;
    let finishSecond;
    const processDuePurchases = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSecond = resolve;
          }),
      )
      .mockResolvedValue({ scannedAllocations: 0, processedPurchases: 0, results: [] });
    const runner = createReservationExpiryRunner({ processDuePurchases, ...scheduler });

    expect(runner.start()).toBe(true);
    expect(runner.start()).toBe(false);
    expect(processDuePurchases).toHaveBeenCalledTimes(1);
    expect(scheduler.scheduleTimeout).not.toHaveBeenCalled();
    finishFirst({ scannedAllocations: 0, processedPurchases: 0, results: [] });
    await flush();
    expect(scheduler.scheduleTimeout).toHaveBeenCalledWith(expect.any(Function), 60_000);
    const timer = scheduler.runNext();
    expect(timer.delay).toBe(60_000);
    timer.callback();
    expect(processDuePurchases).toHaveBeenCalledTimes(2);
    finishSecond({ scannedAllocations: 0, processedPurchases: 0, results: [] });
    await flush();
    expect(processDuePurchases).toHaveBeenCalledTimes(2);
    await runner.stop();
  });

  it('logs aggregate successful work but stays quiet for an empty cycle', async () => {
    const scheduler = makeScheduler();
    const logger = { info: vi.fn(), error: vi.fn() };
    const processDuePurchases = vi.fn().mockResolvedValue({
      scannedAllocations: 2,
      processedPurchases: 2,
      results: [{ outcome: 'expired' }, { outcome: 'deferred' }],
    });
    const runner = createReservationExpiryRunner({ processDuePurchases, logger, ...scheduler });

    runner.start();
    await runner.stop();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'reservation_expiry.cycle_completed',
        processedPurchases: 2,
        outcomes: { expired: 1, deferred: 1 },
      }),
      expect.any(String),
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('contains a failed cycle and waits one full interval before recovering', async () => {
    const scheduler = makeScheduler();
    const logger = { info: vi.fn(), error: vi.fn() };
    const processDuePurchases = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('private detail'), { name: 'MongoError' }))
      .mockResolvedValue({ scannedAllocations: 0, processedPurchases: 0, results: [] });
    const runner = createReservationExpiryRunner({ processDuePurchases, logger, ...scheduler });

    runner.start();
    await flush();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'reservation_expiry.cycle_failed',
        errorName: 'Error',
      }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('private detail');
    expect(scheduler.scheduleTimeout).toHaveBeenCalledTimes(1);
    expect(processDuePurchases).toHaveBeenCalledTimes(1);
    scheduler.runNext();
    await flush();
    expect(processDuePurchases).toHaveBeenCalledTimes(2);
    await runner.stop();
    expect(scheduler.timers.size).toBe(0);
  });

  it('clears the pending timer and awaits active work on repeated stop', async () => {
    const scheduler = makeScheduler();
    const processDuePurchases = vi.fn().mockResolvedValue({
      scannedAllocations: 0,
      processedPurchases: 0,
      results: [],
    });
    const runner = createReservationExpiryRunner({ processDuePurchases, ...scheduler });
    runner.start();
    await flush();
    expect(scheduler.timers.size).toBe(1);
    const pendingTimer = scheduler.timers.values().next().value;
    const firstStop = runner.stop();
    const secondStop = runner.stop();
    expect(scheduler.cancelTimeout).toHaveBeenCalledOnce();
    pendingTimer.callback();
    await Promise.all([firstStop, secondStop]);
    expect(runner.start()).toBe(false);
    expect(scheduler.timers.size).toBe(0);
    expect(processDuePurchases).toHaveBeenCalledOnce();
  });

  it('waits for active processing during shutdown and schedules no later cycle', async () => {
    const scheduler = makeScheduler();
    let finish;
    const processDuePurchases = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const runner = createReservationExpiryRunner({ processDuePurchases, ...scheduler });
    runner.start();
    let stopped = false;
    const stopping = runner.stop().then(() => (stopped = true));
    await flush();
    expect(stopped).toBe(false);
    finish({ scannedAllocations: 0, processedPurchases: 0, results: [] });
    await stopping;
    expect(stopped).toBe(true);
    expect(scheduler.timers.size).toBe(0);
    expect(processDuePurchases).toHaveBeenCalledOnce();
  });

  it.each([
    [{ intervalMs: 0 }, RangeError],
    [{ intervalMs: 86_400_001 }, RangeError],
    [{ batchSize: 101 }, RangeError],
    [{ batchSize: 0 }, RangeError],
    [{ processDuePurchases: undefined }, TypeError],
  ])('rejects invalid runner configuration %o', (options, errorType) => {
    expect(() =>
      createReservationExpiryRunner({ processDuePurchases: vi.fn(), ...options }),
    ).toThrow(errorType);
  });
});
