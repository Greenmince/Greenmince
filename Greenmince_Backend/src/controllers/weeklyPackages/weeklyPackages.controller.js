import { sendSuccess } from '../../utils/successResponse.js';

export function createWeeklyPackagesController({ service }) {
  return {
    noStore(_request, response, next) {
      response.set('Cache-Control', 'no-store');
      response.set('Pragma', 'no-cache');
      delete _request.headers['if-none-match'];
      next();
    },
    async listAdmin(_request, response) {
      return sendSuccess(response, {
        message: 'Weekly packages retrieved',
        data: await service.listAdmin(),
      });
    },
    async create(request, response) {
      const data = await service.create(request.validatedBody, request);
      response.set('ETag', `"${data.version}"`);
      return sendSuccess(response, { statusCode: 201, message: 'Weekly package created', data });
    },
    async getAdmin(request, response) {
      const data = await service.getAdmin(request.validatedParams.packageId);
      response.set('ETag', `"${data.version}"`);
      return sendSuccess(response, { message: 'Weekly package retrieved', data });
    },
    async update(request, response) {
      const data = await service.update(
        request.validatedParams.packageId,
        request.expectedVersion,
        request.validatedBody,
        request,
      );
      response.set('ETag', `"${data.version}"`);
      return sendSuccess(response, { message: 'Weekly package updated', data });
    },
    async preview(request, response) {
      return sendSuccess(response, {
        message: 'Weekly package preview retrieved',
        data: await service.preview(request.validatedParams.packageId),
      });
    },
    async listPublic(_request, response) {
      return sendSuccess(response, {
        message: 'Weekly packages retrieved',
        data: await service.listPublic(),
      });
    },
    async detail(request, response) {
      return sendSuccess(response, {
        message: 'Weekly package retrieved',
        data: await service.detail(request.validatedParams.packageId),
      });
    },
    async eligibility(request, response) {
      return sendSuccess(response, {
        message: 'Weekly package eligibility evaluated',
        data: await service.eligibility(request.validatedParams.packageId, request.validatedBody),
      });
    },
  };
}
