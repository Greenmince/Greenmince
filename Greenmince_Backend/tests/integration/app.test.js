import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';

describe('createApp', () => {
  it('returns an Express application', () => {
    const app = createApp();

    expect(typeof app).toBe('function');
    expect(app).toHaveProperty('listen');
  });

  it('returns HTTP 200 from the health endpoint', async () => {
    const response = await request(createApp()).get('/api/v1/health');

    expect(response.status).toBe(200);
  });

  it('returns the expected health response', async () => {
    const response = await request(createApp()).get('/api/v1/health');

    expect(response.body).toEqual({
      status: 'ok',
      service: 'greenmince-backend',
    });
  });

  it('serves the health response as JSON', async () => {
    const response = await request(createApp()).get('/api/v1/health');

    expect(response.headers['content-type']).toMatch(/application\/json/);
  });

  it('omits the X-Powered-By response header', async () => {
    const response = await request(createApp()).get('/api/v1/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('returns HTTP 404 for unknown routes', async () => {
    const response = await request(createApp()).get('/api/v1/unknown');

    expect(response.status).toBe(404);
  });

  it('creates independent application instances', () => {
    const firstApp = createApp();
    const secondApp = createApp();

    firstApp.locals.instanceMarker = 'first';

    expect(secondApp).not.toBe(firstApp);
    expect(secondApp.locals).not.toBe(firstApp.locals);
    expect(secondApp.locals.instanceMarker).toBeUndefined();
  });
});
