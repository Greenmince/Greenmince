import { sendSuccess } from '../../utils/successResponse.js';

function setVersion(response, resource) {
  response.set('ETag', `"${resource.version}"`);
}

export function createCatalogMastersController({ service }) {
  return {
    createCategory: async (request, response) => {
      const category = await service.createCategory({ input: request.validatedBody, request });
      setVersion(response, category);
      return sendSuccess(response, {
        statusCode: 201,
        message: 'Category created',
        data: category,
      });
    },
    listCategories: async (request, response) => {
      const result = await service.listCategories(request.validatedQuery);
      return sendSuccess(response, {
        message: 'Categories retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    getCategory: async (request, response) => {
      const category = await service.getCategory(request.validatedParams.categoryId);
      setVersion(response, category);
      return sendSuccess(response, { message: 'Category retrieved', data: category });
    },
    updateCategory: async (request, response) => {
      const category = await service.updateCategory({
        id: request.validatedParams.categoryId,
        expectedVersion: request.expectedVersion,
        input: request.validatedBody,
        request,
      });
      setVersion(response, category);
      return sendSuccess(response, { message: 'Category updated', data: category });
    },
    setCategoryStatus: async (request, response) => {
      const category = await service.setCategoryStatus({
        id: request.validatedParams.categoryId,
        expectedVersion: request.expectedVersion,
        status: request.validatedBody.status,
        request,
      });
      setVersion(response, category);
      return sendSuccess(response, { message: 'Category status updated', data: category });
    },
    archiveCategory: async (request, response) => {
      await service.archiveCategory({
        id: request.validatedParams.categoryId,
        expectedVersion: request.expectedVersion,
        request,
      });
      return sendSuccess(response, { statusCode: 204, message: 'Category archived' });
    },
    createIngredient: async (request, response) => {
      const ingredient = await service.createIngredient({ input: request.validatedBody, request });
      setVersion(response, ingredient);
      return sendSuccess(response, {
        statusCode: 201,
        message: 'Ingredient created',
        data: ingredient,
      });
    },
    listIngredients: async (request, response) => {
      const result = await service.listIngredients(request.validatedQuery);
      return sendSuccess(response, {
        message: 'Ingredients retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    getIngredient: async (request, response) => {
      const ingredient = await service.getIngredient(request.validatedParams.ingredientId);
      setVersion(response, ingredient);
      return sendSuccess(response, { message: 'Ingredient retrieved', data: ingredient });
    },
    updateIngredient: async (request, response) => {
      const ingredient = await service.updateIngredient({
        id: request.validatedParams.ingredientId,
        expectedVersion: request.expectedVersion,
        input: request.validatedBody,
        request,
      });
      setVersion(response, ingredient);
      return sendSuccess(response, { message: 'Ingredient updated', data: ingredient });
    },
    setIngredientStatus: async (request, response) => {
      const ingredient = await service.setIngredientStatus({
        id: request.validatedParams.ingredientId,
        expectedVersion: request.expectedVersion,
        status: request.validatedBody.status,
        request,
      });
      setVersion(response, ingredient);
      return sendSuccess(response, { message: 'Ingredient status updated', data: ingredient });
    },
    archiveIngredient: async (request, response) => {
      await service.archiveIngredient({
        id: request.validatedParams.ingredientId,
        expectedVersion: request.expectedVersion,
        request,
      });
      return sendSuccess(response, { statusCode: 204, message: 'Ingredient archived' });
    },
  };
}
