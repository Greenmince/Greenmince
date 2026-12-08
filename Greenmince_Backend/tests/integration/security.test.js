import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';

describe('security and cookie middleware', () => {
  it('sets Helmet security headers and omits X-Powered-By', async () => {
    const response = await request(createApp()).get('/api/v1/health');

    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('parses cookies without requiring a signing secret', async () => {
    const app = express();
    app.use(cookieParser());
    app.get('/cookie', (requestObject, response) => {
      response.json({ hasSessionCookie: requestObject.cookies.session === 'synthetic-value' });
    });

    const response = await request(app).get('/cookie').set('Cookie', 'session=synthetic-value');

    expect(response.body).toEqual({ hasSessionCookie: true });
  });

  it('keeps liveness successful while MongoDB is unavailable', async () => {
    const response = await request(createApp({ databaseConnected: () => false })).get(
      '/api/v1/health',
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', service: 'greenmince-backend' });
  });

  it('reports readiness only when the database is connected', async () => {
    const readyResponse = await request(createApp({ databaseConnected: () => true })).get(
      '/api/v1/ready',
    );
    const notReadyResponse = await request(createApp({ databaseConnected: () => false })).get(
      '/api/v1/ready',
    );

    expect(readyResponse.status).toBe(200);
    expect(readyResponse.body).toEqual({
      success: true,
      message: 'Service ready',
      data: { status: 'ready' },
    });
    expect(notReadyResponse.status).toBe(503);
    expect(notReadyResponse.body).toMatchObject({
      success: false,
      message: 'Internal server error',
      code: 'SERVICE_NOT_READY',
    });
  });

  it('reports not-ready during shutdown without exposing infrastructure details', async () => {
    const response = await request(
      createApp({ databaseConnected: () => true, shuttingDown: () => true }),
    ).get('/api/v1/ready');

    expect(response.status).toBe(503);
    expect(response.body.message).toBe('Internal server error');
  });
});
