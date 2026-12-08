import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnvironment } from '../../src/config/env.js';

function createLimitedApp(maxRequests) {
  const configuration = validateEnvironment({
    NODE_ENV: 'test',
    RATE_LIMIT_WINDOW_MS: '60000',
    RATE_LIMIT_MAX_REQUESTS: String(maxRequests),
  });

  return createApp({ configuration, databaseConnected: () => true });
}

describe('API rate limiting', () => {
  it('allows requests within the configured threshold and returns rate headers', async () => {
    const app = createLimitedApp(2);
    const firstResponse = await request(app).get('/api/v1/unregistered');
    const secondResponse = await request(app).get('/api/v1/unregistered');

    expect(firstResponse.status).toBe(404);
    expect(secondResponse.status).toBe(404);
    expect(firstResponse.headers.ratelimit).toBeDefined();
    expect(firstResponse.headers['ratelimit-policy']).toBeDefined();
  });

  it('returns the standardized 429 response and request ID after the threshold', async () => {
    const app = createLimitedApp(1);
    await request(app).get('/api/v1/unregistered');

    const response = await request(app).get('/api/v1/unregistered');

    expect(response.status).toBe(429);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Too many requests. Please try again later.',
      code: 'RATE_LIMIT_EXCEEDED',
      requestId: response.headers['x-request-id'],
    });
    expect(response.headers['ratelimit']).toBeDefined();
    expect(response.headers['retry-after']).toBeDefined();
  });

  it('does not count liveness or readiness probes against the API limit', async () => {
    const app = createLimitedApp(1);

    expect((await request(app).get('/api/v1/health')).status).toBe(200);
    expect((await request(app).get('/api/v1/ready')).status).toBe(200);
    expect((await request(app).get('/api/v1/unregistered')).status).toBe(404);
    expect((await request(app).get('/api/v1/unregistered')).status).toBe(429);
  });

  it('uses an independent in-memory store for each application instance', async () => {
    const firstApp = createLimitedApp(1);
    const secondApp = createLimitedApp(1);

    await request(firstApp).get('/api/v1/unregistered');
    expect((await request(firstApp).get('/api/v1/unregistered')).status).toBe(429);
    expect((await request(secondApp).get('/api/v1/unregistered')).status).toBe(404);
  });
});
