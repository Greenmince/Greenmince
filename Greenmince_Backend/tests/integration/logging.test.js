import express from 'express';
import { Writable } from 'node:stream';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/config/logger.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { createHttpLogger } from '../../src/middleware/httpLogger.js';
import { requestId } from '../../src/middleware/requestId.js';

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

describe('HTTP request logging', () => {
  it('correlates safe request logs and omits query, headers, body, and error contents', async () => {
    const { destination, lines } = createLogDestination();
    const logger = createLogger({ level: 'info', destination });
    const app = express();
    const syntheticSecret = 'synthetic-log-secret';

    app.use(requestId);
    app.use(createHttpLogger(logger));
    app.use(express.json());
    app.post('/safe-path', () => {
      throw new Error(syntheticSecret);
    });
    app.use(errorHandler);

    const response = await request(app)
      .post(`/safe-path?token=${syntheticSecret}`)
      .set('Authorization', `Bearer ${syntheticSecret}`)
      .set('Cookie', `session=${syntheticSecret}`)
      .send({ password: syntheticSecret });
    await new Promise((resolve) => {
      logger.flush(resolve);
    });

    expect(response.status).toBe(500);
    expect(response.body.requestId).toBe(response.headers['x-request-id']);
    expect(lines).toHaveLength(1);

    const logRecord = JSON.parse(lines[0]);
    expect(logRecord.requestId).toBe(response.headers['x-request-id']);
    expect(logRecord.request).toMatchObject({ method: 'POST', path: '/safe-path' });
    expect(logRecord.response.statusCode).toBe(500);
    expect(logRecord.responseTimeMs).toEqual(expect.any(Number));
    expect(lines.join('')).not.toContain(syntheticSecret);
  });
});
