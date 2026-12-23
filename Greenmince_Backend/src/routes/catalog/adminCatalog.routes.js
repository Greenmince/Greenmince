import { Router } from 'express';
import multer from 'multer';
import { createCatalogMastersController } from '../../controllers/catalog/catalogMasters.controller.js';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createCatalogMastersService } from '../../modules/catalog/catalogMasters.service.js';
import { createCatalogProductsController } from '../../controllers/catalog/catalogProducts.controller.js';
import { createCatalogProductsService } from '../../modules/catalog/catalogProducts.service.js';
import {
  categoryCreateSchema,
  categoryListQuerySchema,
  categoryStatusSchema,
  categoryUpdateSchema,
  ingredientCreateSchema,
  ingredientIdSchema,
  ingredientListQuerySchema,
  ingredientStatusSchema,
  ingredientUpdateSchema,
  requireIfMatch,
  resourceIdSchema,
  validateCatalog,
} from '../../validations/catalog/catalogMasters.validation.js';
import {
  productCreateSchema,
  productIdSchema,
  productListQuerySchema,
  productPublishSchema,
  productStatusSchema,
  productUpdateSchema,
  productVariantPathSchema,
  variantCreateSchema,
  variantStatusSchema,
  variantUpdateSchema,
  validateProductCatalog,
} from '../../validations/catalog/catalogProducts.validation.js';
import { AppError } from '../../utils/AppError.js';
import { createCatalogMediaService } from '../../modules/catalog/catalogMedia.service.js';
import {
  catalogMediaAttachmentSchema,
  catalogMediaPathSchema,
  catalogMediaRemovalSchema,
} from '../../validations/catalog/catalogMedia.validation.js';
import { sendSuccess } from '../../utils/successResponse.js';

function requirePublicationKey(request, _response, next) {
  const key = request.get('Idempotency-Key');
  if (typeof key !== 'string' || !/^[A-Za-z0-9._~-]{16,128}$/u.test(key)) {
    next(
      new AppError('A valid Idempotency-Key header is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED'),
    );
    return;
  }
  request.idempotencyKey = key;
  next();
}

export function createAdminCatalogRoutes({ configuration, service, mediaService } = {}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const catalog = service ?? createCatalogMastersService();
  const controller = createCatalogMastersController({ service: catalog });
  const products = createCatalogProductsController({ service: createCatalogProductsService() });
  const media = mediaService ?? createCatalogMediaService({ configuration });
  const admin = (request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    response.set('Pragma', 'no-cache');
    return auth.admin(request, response, next);
  };
  const mutation = [admin, ...auth.csrf('session')];
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: configuration.MEDIA_MAX_UPLOAD_BYTES ?? 5 * 1024 * 1024,
      files: 1,
      fields: 0,
      parts: 1,
    },
  });
  const uploadImage = (request, response, next) => {
    upload.single('image')(request, response, (error) => {
      if (!error) return next();
      if (error instanceof multer.MulterError) {
        const tooLarge = error.code === 'LIMIT_FILE_SIZE';
        next(
          new AppError(
            tooLarge
              ? `Image exceeds the ${Math.ceil((configuration.MEDIA_MAX_UPLOAD_BYTES ?? 5 * 1024 * 1024) / (1024 * 1024))} MiB upload limit.`
              : 'Choose one image file using the image field.',
            tooLarge ? 413 : 400,
            tooLarge ? 'IMAGE_TOO_LARGE' : 'INVALID_IMAGE_UPLOAD',
          ),
        );
        return;
      }
      next(error);
    });
  };

  router.post('/catalog/media', ...mutation, uploadImage, async (request, response) => {
    const result = await media.stageUpload({
      file: request.file,
      administratorId: request.auth.user._id,
    });
    return sendSuccess(response, {
      statusCode: 201,
      message: 'Image uploaded for this administrator.',
      data: result,
    });
  });
  router.get(
    '/catalog/media/:assetId',
    admin,
    validateCatalog(catalogMediaPathSchema, 'params'),
    async (request, response) => {
      const result = await media.getAdministratorMedia(
        request.validatedParams.assetId,
        request.auth.user._id,
      );
      response.set('Cache-Control', 'private, no-store');
      response.set('Cross-Origin-Resource-Policy', 'cross-origin');
      response.type(result.contentType).send(result.bytes);
    },
  );
  router.delete(
    '/catalog/media/:assetId',
    ...mutation,
    validateCatalog(catalogMediaPathSchema, 'params'),
    async (request, response) => {
      await media.discardStaged({
        assetId: request.validatedParams.assetId,
        administratorId: request.auth.user._id,
      });
      return sendSuccess(response, { message: 'Temporary image discarded.' });
    },
  );
  router.post(
    '/catalog/media/:assetId/attachment',
    ...mutation,
    validateCatalog(catalogMediaPathSchema, 'params'),
    requireIfMatch,
    validateCatalog(catalogMediaAttachmentSchema),
    async (request, response) => {
      const result = await media.attach({
        ...request.validatedBody,
        assetId: request.validatedParams.assetId,
        expectedVersion: request.expectedVersion,
        request,
        administratorId: request.auth.user._id,
      });
      response.set('ETag', `"${result.version}"`);
      return sendSuccess(response, { message: 'Catalog image attached.', data: result });
    },
  );
  router.delete(
    '/catalog/media/:assetId/attachment',
    ...mutation,
    validateCatalog(catalogMediaPathSchema, 'params'),
    requireIfMatch,
    validateCatalog(catalogMediaRemovalSchema),
    async (request, response) => {
      const result = await media.detach({
        ...request.validatedBody,
        assetId: request.validatedParams.assetId,
        expectedVersion: request.expectedVersion,
        request,
        administratorId: request.auth.user._id,
      });
      response.set('ETag', `"${result.version}"`);
      return sendSuccess(response, { message: 'Catalog image removed.', data: result });
    },
  );

  router.post(
    '/categories',
    ...mutation,
    validateCatalog(categoryCreateSchema),
    controller.createCategory,
  );
  router.get(
    '/categories',
    admin,
    validateCatalog(categoryListQuerySchema, 'query'),
    controller.listCategories,
  );
  router.get(
    '/categories/:categoryId',
    admin,
    validateCatalog(resourceIdSchema, 'params'),
    controller.getCategory,
  );
  router.patch(
    '/categories/:categoryId',
    ...mutation,
    validateCatalog(resourceIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(categoryUpdateSchema),
    controller.updateCategory,
  );
  router.patch(
    '/categories/:categoryId/status',
    ...mutation,
    validateCatalog(resourceIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(categoryStatusSchema),
    controller.setCategoryStatus,
  );
  router.delete(
    '/categories/:categoryId',
    ...mutation,
    validateCatalog(resourceIdSchema, 'params'),
    requireIfMatch,
    controller.archiveCategory,
  );

  router.post(
    '/ingredients',
    ...mutation,
    validateCatalog(ingredientCreateSchema),
    controller.createIngredient,
  );
  router.get(
    '/ingredients',
    admin,
    validateCatalog(ingredientListQuerySchema, 'query'),
    controller.listIngredients,
  );
  router.get(
    '/ingredients/:ingredientId',
    admin,
    validateCatalog(ingredientIdSchema, 'params'),
    controller.getIngredient,
  );
  router.patch(
    '/ingredients/:ingredientId',
    ...mutation,
    validateCatalog(ingredientIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(ingredientUpdateSchema),
    controller.updateIngredient,
  );
  router.patch(
    '/ingredients/:ingredientId/status',
    ...mutation,
    validateCatalog(ingredientIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(ingredientStatusSchema),
    controller.setIngredientStatus,
  );
  router.delete(
    '/ingredients/:ingredientId',
    ...mutation,
    validateCatalog(ingredientIdSchema, 'params'),
    requireIfMatch,
    controller.archiveIngredient,
  );

  router.post(
    '/products/publish',
    ...mutation,
    requirePublicationKey,
    validateProductCatalog(productPublishSchema),
    products.publishProduct,
  );
  router.post(
    '/products',
    ...mutation,
    validateProductCatalog(productCreateSchema),
    products.createProduct,
  );
  router.get(
    '/products',
    admin,
    validateProductCatalog(productListQuerySchema, 'query'),
    products.listProducts,
  );
  router.get(
    '/products/:productId',
    admin,
    validateProductCatalog(productIdSchema, 'params'),
    products.getProduct,
  );
  router.patch(
    '/products/:productId',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(productUpdateSchema),
    products.updateProduct,
  );
  router.patch(
    '/products/:productId/status',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(productStatusSchema),
    products.setProductStatus,
  );
  router.delete(
    '/products/:productId',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    products.archiveProduct,
  );
  router.post(
    '/products/:productId/variants',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(variantCreateSchema),
    products.createVariant,
  );
  router.patch(
    '/products/:productId/variants/:variantId',
    ...mutation,
    validateProductCatalog(productVariantPathSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(variantUpdateSchema),
    products.updateVariant,
  );
  router.patch(
    '/products/:productId/variants/:variantId/status',
    ...mutation,
    validateProductCatalog(productVariantPathSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(variantStatusSchema),
    products.setVariantStatus,
  );
  router.delete(
    '/products/:productId/variants/:variantId',
    ...mutation,
    validateProductCatalog(productVariantPathSchema, 'params'),
    requireIfMatch,
    products.archiveVariant,
  );

  return router;
}
