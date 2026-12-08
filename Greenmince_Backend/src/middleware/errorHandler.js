import { AppError } from '../utils/AppError.js';

export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    response.err = error;
    next(error);
    return;
  }

  let statusCode = 500;
  let message = 'Internal server error';
  let code = 'INTERNAL_SERVER_ERROR';

  if (error instanceof AppError) {
    statusCode = error.statusCode;
    code = error.code;

    if (statusCode < 500) {
      message = error.message;
    }
  } else if (error?.type === 'entity.parse.failed' && error.status === 400) {
    statusCode = 400;
    message = 'Invalid JSON request body';
    code = 'INVALID_JSON';
  } else if (error?.type === 'entity.too.large' && error.status === 413) {
    statusCode = 413;
    message = 'Request body too large';
    code = 'PAYLOAD_TOO_LARGE';
  }

  const errorResponse = {
    success: false,
    message,
    code,
  };

  if (typeof request.id === 'string') {
    errorResponse.requestId = request.id;
  }

  response.err = error;
  response.status(statusCode).json(errorResponse);
}
