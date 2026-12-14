import { sendSuccess } from '../../utils/successResponse.js';

function noStore(request, response, next) {
  response.set('Cache-Control', 'no-store');
  response.set('Pragma', 'no-cache');
  delete request.headers['if-none-match'];
  next();
}

export function createCatalogPublicController({ service }) {
  return {
    noStore,
    listCategories: async (_req, res) =>
      sendSuccess(res, { message: 'Categories retrieved', data: await service.listCategories() }),
    listProducts: async (req, res) => {
      const result = await service.listProducts(req.validatedQuery);
      return sendSuccess(res, {
        message: 'Products retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    getProduct: async (req, res) =>
      sendSuccess(res, {
        message: 'Product retrieved',
        data: await service.getProduct(req.validatedParams.slug),
      }),
  };
}
