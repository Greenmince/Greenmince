import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnvironment } from '../../src/config/env.js';

const configuration = validateEnvironment({
  CORS_ORIGINS: 'https://shop.example.com,https://admin.example.com',
});

describe('CORS configuration', () => {
  it('allows configured origins and credentialed requests', async () => {
    const response = await request(createApp({ configuration }))
      .get('/api/v1/health')
      .set('Origin', 'https://shop.example.com');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('https://shop.example.com');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-expose-headers']).toContain('ETag');
    expect(response.headers.vary).toContain('Origin');
  });

  it('rejects disallowed origins with the centralized error contract', async () => {
    const response = await request(createApp({ configuration }))
      .get('/api/v1/health')
      .set('Origin', 'https://untrusted.example.com');

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Origin not allowed',
      code: 'CORS_ORIGIN_NOT_ALLOWED',
    });
  });

  it('allows requests without an Origin header', async () => {
    const response = await request(createApp({ configuration })).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('handles allowed preflight requests', async () => {
    const response = await request(createApp({ configuration }))
      .options('/api/v1/health')
      .set('Origin', 'https://admin.example.com')
      .set('Access-Control-Request-Method', 'GET');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('https://admin.example.com');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-allow-methods']).toContain('GET');
  });
});
