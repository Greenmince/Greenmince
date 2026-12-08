import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { requestId } from '../../src/middleware/requestId.js';

describe('request ID middleware', () => {
  it('generates a unique ID for each request and returns it in a header', async () => {
    const app = createApp();
    const firstResponse = await request(app).get('/api/v1/health');
    const secondResponse = await request(app).get('/api/v1/health');

    expect(firstResponse.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(secondResponse.headers['x-request-id']).not.toBe(firstResponse.headers['x-request-id']);
  });

  it('makes the server-generated ID available on the request object', () => {
    const requestObject = { headers: { 'x-request-id': 'client-value' } };
    const responseObject = { setHeader: vi.fn() };
    const next = vi.fn();

    requestId(requestObject, responseObject, next);

    expect(requestObject.id).not.toBe('client-value');
    expect(responseObject.setHeader).toHaveBeenCalledWith('X-Request-Id', requestObject.id);
    expect(next).toHaveBeenCalledOnce();
  });

  it('includes the ID in centralized error responses', async () => {
    const response = await request(createApp()).get('/api/v1/missing');

    expect(response.body.requestId).toBe(response.headers['x-request-id']);
  });
});
