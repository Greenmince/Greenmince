import { describe, expect, it, vi } from 'vitest';
import { sendSuccess } from '../../src/utils/successResponse.js';

function createResponse() {
  const response = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
  };

  return response;
}

describe('sendSuccess', () => {
  it('sends a standard response with data', () => {
    const response = createResponse();

    sendSuccess(response, { statusCode: 201, message: 'Created', data: { id: '123' } });

    expect(response.status).toHaveBeenCalledWith(201);
    expect(response.json).toHaveBeenCalledWith({
      success: true,
      message: 'Created',
      data: { id: '123' },
    });
  });

  it('supports optional pagination metadata', () => {
    const response = createResponse();
    const pagination = { page: 1, limit: 20, total: 35 };

    sendSuccess(response, { message: 'Items retrieved', data: [], pagination });

    expect(response.json).toHaveBeenCalledWith({
      success: true,
      message: 'Items retrieved',
      data: [],
      pagination,
    });
  });

  it('sends no body for HTTP 204', () => {
    const response = createResponse();

    sendSuccess(response, { statusCode: 204, message: 'No content' });

    expect(response.status).toHaveBeenCalledWith(204);
    expect(response.end).toHaveBeenCalledOnce();
    expect(response.json).not.toHaveBeenCalled();
  });

  it('rejects error status codes and malformed messages', () => {
    expect(() => sendSuccess(createResponse(), { statusCode: 500, message: 'Oops' })).toThrow();
    expect(() => sendSuccess(createResponse(), { message: '' })).toThrow();
  });
});
