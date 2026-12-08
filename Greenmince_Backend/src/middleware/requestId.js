import { randomUUID } from 'node:crypto';

export function requestId(request, response, next) {
  const id = randomUUID();

  request.id = id;
  response.setHeader('X-Request-Id', id);
  next();
}
