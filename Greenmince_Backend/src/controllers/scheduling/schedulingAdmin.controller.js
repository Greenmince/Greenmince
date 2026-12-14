import { sendSuccess } from '../../utils/successResponse.js';

function setVersion(response, resource) {
  response.set('ETag', `"${resource.version}"`);
}

export function createSchedulingAdminController({ service }) {
  return {
    createMenu: async (request, response) => {
      const menu = await service.createMenuDraft({ input: request.validatedBody, request });
      setVersion(response, menu);
      return sendSuccess(response, { statusCode: 201, message: 'Menu draft created', data: menu });
    },
    listMenus: async (request, response) => {
      const result = await service.listMenus(request.validatedQuery);
      return sendSuccess(response, {
        message: 'Menus retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    getMenu: async (request, response) => {
      const menu = await service.getMenu(request.validatedParams.menuId);
      setVersion(response, menu);
      return sendSuccess(response, { message: 'Menu retrieved', data: menu });
    },
    updateMenu: async (request, response) => {
      const menu = await service.updateMenuDraft({
        id: request.validatedParams.menuId,
        expectedVersion: request.expectedVersion,
        input: request.validatedBody,
        request,
      });
      setVersion(response, menu);
      return sendSuccess(response, { message: 'Menu updated', data: menu });
    },
    publishMenu: async (request, response) => {
      const menu = await service.publishMenu({
        id: request.validatedParams.menuId,
        expectedVersion: request.expectedVersion,
        request,
      });
      setVersion(response, menu);
      return sendSuccess(response, { message: 'Menu published', data: menu });
    },
    withdrawMenu: async (request, response) => {
      const menu = await service.withdrawMenu({
        id: request.validatedParams.menuId,
        expectedVersion: request.expectedVersion,
        reason: request.validatedBody.reason,
        request,
      });
      setVersion(response, menu);
      return sendSuccess(response, { message: 'Menu withdrawn', data: menu });
    },
    effectiveMenu: async (request, response) => {
      const data = await service.getEffectiveMenu(request.validatedQuery);
      return sendSuccess(response, { message: 'Effective menu retrieved', data });
    },
    listControls: async (request, response) => {
      const result = await service.listControls(request.validatedQuery);
      return sendSuccess(response, {
        message: 'Scheduling controls retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    getControl: async (request, response) => {
      const data = await service.getControl(request.validatedParams.controlId);
      setVersion(response, data);
      return sendSuccess(response, { message: 'Scheduling control retrieved', data });
    },
    effectiveControls: async (request, response) => {
      const result = await service.resolveOperationalSnapshot(request.validatedQuery);
      if (result.coordinationVersion !== null)
        response.set('ETag', `"${result.coordinationVersion}"`);
      return sendSuccess(response, {
        message: 'Effective scheduling controls retrieved',
        data: result,
      });
    },
    setGlobalControls: async (request, response) => {
      const data = await service.setGlobalControls({
        input: request.validatedBody,
        expectedVersion: request.expectedVersion,
        request,
      });
      response.set('ETag', `"${request.expectedVersion + 1}"`);
      return sendSuccess(response, { message: 'Global scheduling controls updated', data });
    },
    createRestriction: async (request, response) => {
      const data = await service.createRestriction({ input: request.validatedBody, request });
      setVersion(response, data);
      return sendSuccess(response, {
        statusCode: 201,
        message: 'Scheduling restriction created',
        data,
      });
    },
    updateControl: async (request, response) => {
      const data = await service.updateControl({
        id: request.validatedParams.controlId,
        expectedVersion: request.expectedVersion,
        input: request.validatedBody,
        request,
      });
      setVersion(response, data);
      return sendSuccess(response, { message: 'Scheduling control updated', data });
    },
    createWeekendException: async (request, response) => {
      const data = await service.createRestriction({
        input: { ...request.validatedBody, scope: 'weekend_exception', open: true },
        request,
      });
      setVersion(response, data);
      return sendSuccess(response, {
        statusCode: 201,
        message: 'Weekend meal exception created',
        data,
      });
    },
    updateWeekendException: async (request, response) => {
      const data = await service.updateControl({
        id: request.validatedParams.controlId,
        expectedVersion: request.expectedVersion,
        input: request.validatedBody,
        request,
        weekend: true,
      });
      setVersion(response, data);
      return sendSuccess(response, { message: 'Weekend meal exception updated', data });
    },
  };
}
