import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/utils/AppError.js';

describe('AppError', () => {
  it('extends the native Error class', () => {
    const error = new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
  });

  it('stores its message, status code, machine code, and operational marker', () => {
    const error = new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');

    expect(error.message).toBe('Product not found');
    expect(error.statusCode).toBe(404);
    expect(error.code).toBe('PRODUCT_NOT_FOUND');
    expect(error.isOperational).toBe(true);
  });

  it('preserves a native error stack', () => {
    const error = new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');

    expect(error.stack).toContain('AppError: Product not found');
    expect(error.stack).toContain('AppError.test.js');
  });

  it.each([399, 600, 400.5, '404', NaN])('rejects invalid status code %s', (statusCode) => {
    expect(() => new AppError('Invalid error', statusCode, 'INVALID_ERROR')).toThrow(RangeError);
  });

  it.each([
    ['', 404, 'INVALID_ERROR'],
    [null, 404, 'INVALID_ERROR'],
    ['Invalid error', undefined, 'INVALID_ERROR'],
    ['Invalid error', 404, ''],
    ['Invalid error', 404, 'invalid_error'],
    ['Invalid error', 404, 'INVALID ERROR'],
  ])('rejects malformed constructor arguments', (...args) => {
    expect(() => new AppError(...args)).toThrow();
  });
});
