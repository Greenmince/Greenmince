import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';

const origins = ['http://localhost:5173', 'http://localhost:5174'];
const configuration = {
  NODE_ENV: 'test',
  AUTH_ENABLED: false,
  auth: { enabled: false },
  CORS_ORIGINS: origins,
  LOG_LEVEL: 'silent',
  RATE_LIMIT_WINDOW_MS: 900_000,
  RATE_LIMIT_MAX_REQUESTS: 300,
};

describe('representative frontend HTTP contracts', () => {
  it('returns health as its documented non-envelope response', async () => {
    const response = await request(createApp({ configuration })).get('/api/v1/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', service: 'greenmince-backend' });
  });

  it('returns the standard error envelope for a readiness failure', async () => {
    const response = await request(
      createApp({ configuration, startupReady: () => false, databaseConnected: () => false }),
    ).get('/api/v1/ready');
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Internal server error',
      code: 'SERVICE_NOT_READY',
    });
    expect(response.body.requestId).toEqual(expect.any(String));
  });

  it('rejects a disallowed browser Origin with the standard error contract', async () => {
    const response = await request(createApp({ configuration }))
      .get('/api/v1/catalog/categories')
      .set('Origin', 'https://untrusted.example');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Origin not allowed',
      code: 'CORS_ORIGIN_NOT_ALLOWED',
    });
  });

  it('returns request-validation errors before calling public business services', async () => {
    const response = await request(createApp({ configuration }))
      .post('/api/v1/weekly-packages/not-a-uuid/eligibility')
      .set('Origin', origins[0])
      .send({});
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(response.body.requestId).toEqual(expect.any(String));
  });
});
