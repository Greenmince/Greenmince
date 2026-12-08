const validSuccessStatuses = new Set([200, 201, 202, 203, 204, 205, 206]);

export function sendSuccess(response, { statusCode = 200, message, data, pagination } = {}) {
  if (!validSuccessStatuses.has(statusCode)) {
    throw new RangeError('Success response statusCode must be a supported 2xx status.');
  }

  if (typeof message !== 'string' || message.trim().length === 0) {
    throw new TypeError('Success response message must be a non-empty string.');
  }

  if (statusCode === 204) {
    return response.status(statusCode).end();
  }

  const body = { success: true, message };

  if (data !== undefined) {
    body.data = data;
  }

  if (pagination !== undefined) {
    body.pagination = pagination;
  }

  return response.status(statusCode).json(body);
}
