import { sendSuccess } from '../../utils/successResponse.js';

function noStore(request, response, next) {
  response.set('Cache-Control', 'no-store');
  response.set('Pragma', 'no-cache');
  delete request.headers['if-none-match'];
  next();
}

export function createSchedulingPublicController({ service }) {
  return {
    noStore,
    status: async (_request, response) =>
      sendSuccess(response, {
        message: 'Scheduling status retrieved',
        data: await service.getStatus(),
      }),
    menu: async (request, response) =>
      sendSuccess(response, {
        message: 'Next-day meal menu retrieved',
        data: await service.getMenu(request.validatedQuery),
      }),
    availability: async (request, response) =>
      sendSuccess(response, {
        message: 'Product availability retrieved',
        data: await service.getAvailability({
          ...request.validatedParams,
          ...request.validatedQuery,
        }),
      }),
  };
}
