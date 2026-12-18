import { sendSuccess } from '../../utils/successResponse.js';

export function createComboOffersController({ service }) {
  return {
    async listAdmin(req, res) {
      const result = await service.listAdmin(req.validatedQuery);
      return sendSuccess(res, {
        message: 'Combo offers retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    async create(req, res) {
      const data = await service.create(req.validatedBody, req);
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { statusCode: 201, message: 'Combo offer created', data });
    },
    async getAdmin(req, res) {
      const data = await service.getAdmin(req.validatedParams.comboId);
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { message: 'Combo offer retrieved', data });
    },
    async update(req, res) {
      const data = await service.update(
        req.validatedParams.comboId,
        req.expectedVersion,
        req.validatedBody,
        req,
      );
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { message: 'Combo offer updated', data });
    },
    async preview(req, res) {
      return sendSuccess(res, {
        message: 'Combo offer preview retrieved',
        data: await service.preview(req.validatedParams.comboId),
      });
    },
    async listPublic(req, res) {
      res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
      delete req.headers['if-none-match'];
      const result = await service.publicList(req.validatedQuery);
      return sendSuccess(res, {
        message: 'Combo offers retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    async detail(req, res) {
      res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
      delete req.headers['if-none-match'];
      return sendSuccess(res, {
        message: 'Combo offer retrieved',
        data: await service.detail(req.validatedParams.comboId, req.validatedQuery),
      });
    },
    async availability(req, res) {
      res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
      delete req.headers['if-none-match'];
      return sendSuccess(res, {
        message: 'Combo availability retrieved',
        data: await service.availability(req.validatedParams.comboId, req.validatedQuery),
      });
    },
  };
}

export function createCapacityLimitsController({ service }) {
  return {
    async list(req, res) {
      const result = await service.list(req.validatedQuery);
      return sendSuccess(res, {
        message: 'Capacity limits retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    async create(req, res) {
      const data = await service.create(req.validatedBody, req);
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { statusCode: 201, message: 'Capacity limit created', data });
    },
    async get(req, res) {
      const data = await service.get(req.validatedParams.limitId);
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { message: 'Capacity limit retrieved', data });
    },
    async demand(req, res) {
      return sendSuccess(res, {
        message: 'Capacity demand retrieved',
        data: await service.demand(req.validatedQuery),
      });
    },
    async update(req, res) {
      const data = await service.update(
        req.validatedParams.limitId,
        req.expectedVersion,
        req.validatedBody,
        req,
      );
      res.set('ETag', `"${data.version}"`);
      return sendSuccess(res, { message: 'Capacity limit updated', data });
    },
  };
}
