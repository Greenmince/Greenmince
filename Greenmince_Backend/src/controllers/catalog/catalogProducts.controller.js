import { sendSuccess } from '../../utils/successResponse.js';

const setVersion = (response, value) => response.set('ETag', `"${value.version}"`);
export function createCatalogProductsController({ service }) {
  return {
    publishProduct: async (req, res) => {
      const data = await service.publishProduct({
        input: req.validatedBody,
        request: req,
        idempotencyKey: req.idempotencyKey,
      });
      setVersion(res, data);
      return sendSuccess(res, { statusCode: 201, message: 'Product published', data });
    },
    createProduct: async (req, res) => {
      const data = await service.createProduct({ input: req.validatedBody, request: req });
      setVersion(res, data);
      return sendSuccess(res, { statusCode: 201, message: 'Product created', data });
    },
    listProducts: async (req, res) => {
      const result = await service.listProducts(req.validatedQuery);
      return sendSuccess(res, {
        message: 'Products retrieved',
        data: result.data,
        pagination: result.pagination,
      });
    },
    getProduct: async (req, res) => {
      const data = await service.getProduct(req.validatedParams.productId);
      setVersion(res, data);
      return sendSuccess(res, { message: 'Product retrieved', data });
    },
    updateProduct: async (req, res) => {
      const data = await service.updateProduct({
        id: req.validatedParams.productId,
        expectedVersion: req.expectedVersion,
        input: req.validatedBody,
        request: req,
      });
      setVersion(res, data);
      return sendSuccess(res, { message: 'Product updated', data });
    },
    setProductStatus: async (req, res) => {
      const data = await service.setProductStatus({
        id: req.validatedParams.productId,
        expectedVersion: req.expectedVersion,
        status: req.validatedBody.status,
        request: req,
      });
      setVersion(res, data);
      return sendSuccess(res, { message: 'Product status updated', data });
    },
    archiveProduct: async (req, res) => {
      await service.archiveProduct({
        id: req.validatedParams.productId,
        expectedVersion: req.expectedVersion,
        request: req,
      });
      return sendSuccess(res, { statusCode: 204, message: 'Product archived' });
    },
    createVariant: async (req, res) => {
      const data = await service.createVariant({
        id: req.validatedParams.productId,
        expectedVersion: req.expectedVersion,
        input: req.validatedBody,
        request: req,
      });
      setVersion(res, data);
      return sendSuccess(res, { statusCode: 201, message: 'Variant created', data });
    },
    updateVariant: async (req, res) => {
      const data = await service.updateVariant({
        id: req.validatedParams.productId,
        variantId: req.validatedParams.variantId,
        expectedVersion: req.expectedVersion,
        input: req.validatedBody,
        request: req,
      });
      setVersion(res, data);
      return sendSuccess(res, { message: 'Variant updated', data });
    },
    setVariantStatus: async (req, res) => {
      const data = await service.setVariantStatus({
        id: req.validatedParams.productId,
        variantId: req.validatedParams.variantId,
        expectedVersion: req.expectedVersion,
        status: req.validatedBody.status,
        request: req,
      });
      setVersion(res, data);
      return sendSuccess(res, { message: 'Variant status updated', data });
    },
    archiveVariant: async (req, res) => {
      await service.archiveVariant({
        id: req.validatedParams.productId,
        variantId: req.validatedParams.variantId,
        expectedVersion: req.expectedVersion,
        request: req,
      });
      return sendSuccess(res, { statusCode: 204, message: 'Variant archived' });
    },
  };
}
