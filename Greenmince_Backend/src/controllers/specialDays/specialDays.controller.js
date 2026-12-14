import { sendSuccess } from '../../utils/successResponse.js';
export function createSpecialDaysController({ service }) {
  return {
    async listAdmin(req, res) {
      return sendSuccess(res, {
        message: 'Special Days retrieved',
        data: await service.listAdmin(req.validatedQuery),
      });
    },
    async create(req, res) {
      const data = await service.create(req.validatedBody, req);
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { statusCode: 201, message: 'Special Day created', data });
    },
    async getAdmin(req, res) {
      const data = await service.getAdmin(req.validatedParams.specialDayId);
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { message: 'Special Day retrieved', data });
    },
    async update(req, res) {
      const data = await service.update(
        req.validatedParams.specialDayId,
        req.expectedVersion,
        req.validatedBody,
        req,
      );
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { message: 'Special Day updated', data });
    },
    async preview(req, res) {
      return sendSuccess(res, {
        message: 'Special Day preview retrieved',
        data: await service.preview(req.validatedParams.specialDayId),
      });
    },
    async listPublic(_req, res) {
      res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
      delete _req.headers['if-none-match'];
      return sendSuccess(res, {
        message: 'Special Days retrieved',
        data: await service.listPublic(),
      });
    },
    async detail(req, res) {
      res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
      delete req.headers['if-none-match'];
      return sendSuccess(res, {
        message: 'Special Day retrieved',
        data: await service.detail(req.params.specialDayId),
      });
    },
  };
}
