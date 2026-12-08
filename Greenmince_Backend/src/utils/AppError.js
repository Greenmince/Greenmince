export class AppError extends Error {
  constructor(message, statusCode, code) {
    if (typeof message !== 'string' || message.trim().length === 0) {
      throw new TypeError('AppError message must be a non-empty string.');
    }

    if (!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
      throw new RangeError('AppError statusCode must be an integer from 400 through 599.');
    }

    if (typeof code !== 'string' || !/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(code)) {
      throw new TypeError('AppError code must be a stable uppercase identifier.');
    }

    super(message);

    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
  }
}
