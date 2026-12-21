import { describe, expect, it } from 'vitest';
import { normalizeApiError, unwrapEnvelope } from '../../../src/redux/api/error.js';

describe('API envelopes', () => {
  it('unwraps success data and normalizes stable error fields', () => {
    expect(unwrapEnvelope({ data: { success: true, data: { ok: true } } }).data).toEqual({
      ok: true,
    });
    expect(
      normalizeApiError(
        { status: 422, data: { code: 'VALIDATION_ERROR', message: 'Invalid' } },
        'req-1',
      ),
    ).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Invalid',
      requestId: 'req-1',
    });
  });

  it('uses safe fallback text for malformed and network errors', () => {
    expect(normalizeApiError({ status: 'FETCH_ERROR', data: 'private detail' }).message).toBe(
      'The request could not be completed.',
    );
    expect(unwrapEnvelope({ data: undefined })).toEqual({ data: undefined });
  });
});
