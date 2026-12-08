import pinoHttp from 'pino-http';
import {
  serializeErrorSafely,
  serializeRequestSafely,
  serializeResponseSafely,
} from '../config/logger.js';

export function createHttpLogger(logger) {
  return pinoHttp({
    logger,
    genReqId: (request) => request.id,
    customProps: (request) => ({ requestId: request.id }),
    customAttributeKeys: {
      req: 'request',
      res: 'response',
      err: 'error',
      reqId: 'requestId',
      responseTime: 'responseTimeMs',
    },
    customLogLevel(_request, response) {
      if (response.statusCode >= 500) {
        return 'error';
      }

      if (response.statusCode >= 400) {
        return 'warn';
      }

      return 'info';
    },
    customSuccessMessage: () => 'HTTP request completed',
    customErrorMessage: () => 'HTTP request failed',
    serializers: {
      err: serializeErrorSafely,
      req: serializeRequestSafely,
      res: serializeResponseSafely,
      error: serializeErrorSafely,
      request: serializeRequestSafely,
      response: serializeResponseSafely,
    },
    wrapSerializers: false,
  });
}
