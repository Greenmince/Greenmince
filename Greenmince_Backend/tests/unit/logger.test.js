import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, serializeErrorSafely } from '../../src/config/logger.js';
import { AppError } from '../../src/utils/AppError.js';

function createLogDestination() {
  const lines = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });

  return { destination, lines };
}

describe('structured application logger', () => {
  it('honors the configured log level', async () => {
    const { destination, lines } = createLogDestination();
    const logger = createLogger({ level: 'warn', destination });

    logger.info({ event: 'below_threshold' }, 'not emitted');
    logger.warn({ event: 'at_threshold' }, 'emitted');
    await new Promise((resolve) => {
      logger.flush(resolve);
    });

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).level).toBe(40);
  });

  it('redacts credential fields and omits arbitrary error messages and stacks', async () => {
    const { destination, lines } = createLogDestination();
    const logger = createLogger({ level: 'info', destination });
    const syntheticSecret = 'synthetic-password-must-not-appear';

    logger.error(
      {
        password: syntheticSecret,
        MONGODB_URI: `mongodb://user:${syntheticSecret}@localhost/db`,
        nested: { accessToken: syntheticSecret },
        err: new Error(syntheticSecret),
      },
      'Request failed',
    );
    await new Promise((resolve) => {
      logger.flush(resolve);
    });

    const output = lines.join('');
    expect(output).not.toContain(syntheticSecret);
    expect(output).toContain('[Redacted]');
    expect(output).not.toContain('stack');
  });

  it('serializes operational errors without exposing their messages', () => {
    const error = new AppError('Synthetic private detail', 503, 'SERVICE_UNAVAILABLE');

    expect(serializeErrorSafely(error)).toEqual({
      type: 'AppError',
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      operational: true,
    });
    expect(JSON.stringify(serializeErrorSafely(error))).not.toContain('Synthetic private detail');
  });

  it('does not trust arbitrary error names in log metadata', () => {
    const error = new Error('Synthetic diagnostic detail');
    error.name = 'synthetic-password-value';

    expect(serializeErrorSafely(error)).toEqual({ type: 'Error' });
    expect(JSON.stringify(serializeErrorSafely(error))).not.toContain(error.name);
  });
});
