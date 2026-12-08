import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { notFound } from '../../src/middleware/notFound.js';
import { AppError } from '../../src/utils/AppError.js';

function createErrorTestApp(registerRoutes) {
  const app = express();

  app.use(express.json({ limit: '100kb' }));
  registerRoutes(app);
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

describe('centralized error handling', () => {
  it('returns a standardized response for unknown routes', async () => {
    const response = await request(createApp()).get('/api/v1/missing?token=do-not-echo');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      message: 'Route not found',
      code: 'ROUTE_NOT_FOUND',
      requestId: response.headers['x-request-id'],
    });
    expect(response.body.message).not.toContain('token');
    expect(response.headers['content-type']).toMatch(/application\/json/);
  });

  it('returns a trusted operational client error', async () => {
    const app = createErrorTestApp((testApp) => {
      testApp.get('/failure', () => {
        throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');
      });
    });
    const response = await request(app).get('/failure');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      message: 'Product not found',
      code: 'PRODUCT_NOT_FOUND',
    });
  });

  it('sanitizes unexpected synchronous errors', async () => {
    const sensitiveMessage = 'database password must-not-leak';
    const app = createErrorTestApp((testApp) => {
      testApp.get('/failure', () => {
        throw new Error(sensitiveMessage);
      });
    });
    const response = await request(app).get('/failure');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'Internal server error',
      code: 'INTERNAL_SERVER_ERROR',
    });
    expect(JSON.stringify(response.body)).not.toContain(sensitiveMessage);
    expect(response.headers['content-type']).toMatch(/application\/json/);
  });

  it('forwards rejected asynchronous route handlers to the error handler', async () => {
    const app = createErrorTestApp((testApp) => {
      testApp.get('/failure', async () => {
        throw new AppError('Product not found', 404, 'PRODUCT_NOT_FOUND');
      });
    });
    const response = await request(app).get('/failure');

    expect(response.status).toBe(404);
    expect(response.body.code).toBe('PRODUCT_NOT_FOUND');
  });

  it('returns a standardized 400 response for malformed JSON', async () => {
    const response = await request(createApp())
      .post('/api/v1/unknown')
      .set('Content-Type', 'application/json')
      .send('{"invalid":');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Invalid JSON request body',
      code: 'INVALID_JSON',
    });
    expect(response.body.requestId).toBe(response.headers['x-request-id']);
  });

  it('returns a standardized 413 response for oversized JSON', async () => {
    const body = JSON.stringify({ payload: 'a'.repeat(100 * 1024) });
    const response = await request(createApp())
      .post('/api/v1/unknown')
      .set('Content-Type', 'application/json')
      .send(body);

    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Request body too large',
      code: 'PAYLOAD_TOO_LARGE',
    });
    expect(response.body.requestId).toBe(response.headers['x-request-id']);
  });

  it('does not trust arbitrary status or code properties on unknown errors', async () => {
    const app = createErrorTestApp((testApp) => {
      testApp.get('/failure', () => {
        const error = new Error('Sensitive internal message');
        error.statusCode = 401;
        error.code = 'UNTRUSTED_CODE';
        throw error;
      });
    });
    const response = await request(app).get('/failure');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'Internal server error',
      code: 'INTERNAL_SERVER_ERROR',
    });
  });

  it('sanitizes server-side operational errors', async () => {
    const app = createErrorTestApp((testApp) => {
      testApp.get('/failure', () => {
        throw new AppError('Private database detail', 503, 'SERVICE_UNAVAILABLE');
      });
    });
    const response = await request(app).get('/failure');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      success: false,
      message: 'Internal server error',
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(JSON.stringify(response.body)).not.toContain('Private database detail');
  });

  it('delegates errors when response headers have already been sent', () => {
    const error = new Error('Late response error');
    const next = vi.fn();

    errorHandler(error, {}, { headersSent: true }, next);

    expect(next).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledWith(error);
  });
});
