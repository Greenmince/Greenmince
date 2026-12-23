import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../../src/app.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';

const specificationPath = fileURLToPath(
  new URL('../../../../docs/api/openapi.json', import.meta.url),
);

const configuration = (enabled) => ({
  NODE_ENV: 'test',
  AUTH_ENABLED: enabled,
  auth: { enabled },
  CORS_ORIGINS: ['http://localhost:5173', 'http://localhost:5174'],
  LOG_LEVEL: 'silent',
  RATE_LIMIT_WINDOW_MS: 900_000,
  RATE_LIMIT_MAX_REQUESTS: 300,
});

function registeredOperations(app) {
  const operations = [];
  const visit = (stack, prefix = '') => {
    for (const layer of stack) {
      if (layer.route) {
        const routePath = layer.route.path;
        if (typeof routePath !== 'string') throw new Error('Unexpected non-string route path');
        for (const method of Object.keys(layer.route.methods).filter(
          (candidate) => layer.route.methods[candidate],
        )) {
          operations.push({ method: method.toLowerCase(), path: `${prefix}${routePath}` });
        }
      } else if (Array.isArray(layer.handle?.stack)) {
        // Express 5 exposes the original mount path as rawPath on router layers.
        if (typeof layer.rawPath !== 'string') throw new Error('Unexpected router mount layer');
        visit(layer.handle.stack, `${prefix}${layer.rawPath}`);
      }
    }
  };
  visit(app.router.stack);
  return operations;
}

function normalizeExpressPath(path) {
  return path.replace(/:([A-Za-z][A-Za-z0-9_]*)/gu, '{$1}');
}

function specOperations(specification) {
  return Object.entries(specification.paths).flatMap(([path, pathItem]) =>
    Object.entries(pathItem)
      .filter(([method]) =>
        ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'].includes(method),
      )
      .map(([method, operation]) => ({ method, path, operation })),
  );
}

function resolveLocalReference(specification, reference) {
  if (typeof reference !== 'string' || !reference.startsWith('#/')) return undefined;
  return reference
    .slice(2)
    .split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce((value, key) => value?.[key], specification);
}

describe('OpenAPI runtime contract', () => {
  it('declares the optional relative public URL added to registered catalog images', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const image = specification.components.schemas.CatalogImage;
    expect(image.additionalProperties).toBe(false);
    expect(image.properties.url).toMatchObject({
      type: 'string',
      pattern: '^/api/v1/catalog/media/gm_[0-9a-f-]{36}$',
    });
    expect(image.required ?? []).not.toContain('url');
    expect(specification.paths['/api/v1/catalog/media/{assetId}'].get['x-cache-control']).toBe(
      'public, max-age=0, must-revalidate',
    );
  });

  it('matches every explicitly registered auth-enabled method and mounted path', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const actual = registeredOperations(createApp({ configuration: configuration(true) }))
      .map(({ method, path }) => `${method} ${normalizeExpressPath(path)}`)
      .sort();
    const documented = specOperations(specification)
      .map(({ method, path }) => `${method} ${path}`)
      .sort();

    expect(actual).toHaveLength(184);
    expect(new Set(actual).size).toBe(actual.length);
    expect(documented).toEqual(actual);
  });

  it('registers the media upload and attachment routes in the actual application', async () => {
    const app = createApp({ configuration: createEnabledAuthConfiguration() });
    const actual = registeredOperations(app).map(({ method, path }) => `${method} ${path}`);

    expect(actual).toContain('post /api/v1/admin/catalog/media');
    expect(actual).toContain('post /api/v1/admin/catalog/media/:assetId/attachment');
    expect(actual).toContain('delete /api/v1/admin/catalog/media/:assetId/attachment');

    const response = await request(app).post('/api/v1/admin/catalog/media');
    expect(response.status).toBe(401);
    expect(response.body.code).not.toBe('ROUTE_NOT_FOUND');
  });

  it('documents the smaller public-only inventory when authentication is disabled', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const actual = registeredOperations(createApp({ configuration: configuration(false) }))
      .map(({ method, path }) => `${method} ${normalizeExpressPath(path)}`)
      .sort();
    const conditional = specification['x-conditional-route-registration'];
    expect(actual).toHaveLength(17);
    expect(conditional.authenticationEnabled.handlerCount).toBe(184);
    expect(conditional.authenticationDisabled.handlerCount).toBe(actual.length);
    expect(conditional.authenticationDisabled.routes).toEqual(actual);
  });

  it('uses unique operation IDs, declares every path parameter, and resolves local references', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const operations = specOperations(specification);
    const ids = operations.map(({ operation }) => operation.operationId);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);

    for (const { path, operation } of operations) {
      const pathParams = [...path.matchAll(/\{([^}]+)\}/gu)].map((match) => match[1]);
      const declared = (operation.parameters ?? [])
        .filter((parameter) => parameter.in === 'path')
        .map((parameter) => parameter.name);
      expect(declared.sort(), `${operation.operationId} path parameters`).toEqual(
        pathParams.sort(),
      );
    }

    const visit = (value) => {
      if (!value || typeof value !== 'object') return;
      if (typeof value.$ref === 'string' && value.$ref.startsWith('#/')) {
        expect(resolveLocalReference(specification, value.$ref), value.$ref).toBeDefined();
      }
      for (const child of Object.values(value)) visit(child);
    };
    visit(specification);
  });

  it('verifies all administrator authentication and profile contract details', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const operations = [
      ['get', '/api/v1/admin/auth/csrf', undefined, 'AdminCsrfData'],
      ['post', '/api/v1/admin/auth/register', 'AdminRegistration', 'ChallengeData'],
      ['post', '/api/v1/admin/auth/register/verify', 'AdminOtp', 'AdminAuthData'],
      ['post', '/api/v1/admin/auth/register/resend', 'AdminResend', 'ChallengeData'],
      ['post', '/api/v1/admin/auth/login', 'AdminLogin', 'AdminAuthData'],
      ['post', '/api/v1/admin/auth/refresh', undefined, 'AdminRefreshData'],
      ['post', '/api/v1/admin/auth/logout', 'EmptyObject', 'AdminLoggedOutData'],
      ['post', '/api/v1/admin/auth/logout-all', 'EmptyObject', 'AdminLoggedOutEverywhereData'],
      ['post', '/api/v1/admin/auth/password/forgot', 'AdminForgot', 'RecoveryChallengeData'],
      [
        'post',
        '/api/v1/admin/auth/password/reset/resend',
        'AdminRecoveryResend',
        'RecoveryResendData',
      ],
      [
        'post',
        '/api/v1/admin/auth/password/reset/verify',
        'AdminRecoveryVerify',
        'RecoveryVerifiedData',
      ],
      ['post', '/api/v1/admin/auth/password/reset', 'AdminReset', 'AdminPasswordResetData'],
      ['put', '/api/v1/admin/auth/password', 'AdminPasswordChange', 'AdminPasswordChangedData'],
      ['get', '/api/v1/admin/users/me', undefined, 'AdminProfileData'],
      ['patch', '/api/v1/admin/users/me', 'AdminProfilePatch', 'AdminProfileData'],
    ];

    const successStatuses = new Map([
      ['/api/v1/admin/auth/csrf', '200'],
      ['/api/v1/admin/auth/register', '202'],
      ['/api/v1/admin/auth/register/verify', '200'],
      ['/api/v1/admin/auth/register/resend', '202'],
      ['/api/v1/admin/auth/login', '200'],
      ['/api/v1/admin/auth/refresh', '200'],
      ['/api/v1/admin/auth/logout', '200'],
      ['/api/v1/admin/auth/logout-all', '200'],
      ['/api/v1/admin/auth/password/forgot', '202'],
      ['/api/v1/admin/auth/password/reset/resend', '202'],
      ['/api/v1/admin/auth/password/reset/verify', '200'],
      ['/api/v1/admin/auth/password/reset', '200'],
      ['/api/v1/admin/auth/password', '200'],
      ['/api/v1/admin/users/me', '200'],
    ]);
    const sessionCookiePaths = [
      '/api/v1/admin/auth/csrf',
      '/api/v1/admin/auth/register/verify',
      '/api/v1/admin/auth/login',
      '/api/v1/admin/auth/refresh',
      '/api/v1/admin/auth/logout',
      '/api/v1/admin/auth/logout-all',
      '/api/v1/admin/auth/password/reset/verify',
      '/api/v1/admin/auth/password/reset',
      '/api/v1/admin/auth/password',
    ];

    for (const [method, path, requestSchema, responseSchema] of operations) {
      const operation = specification.paths[path][method];
      expect(operation['x-contract-status'], `${method} ${path}`).toBe('complete');
      expect(operation['x-unresolved-contract'], `${method} ${path}`).toBeUndefined();
      expect(operation.operationId).toBeTruthy();
      expect(operation['x-authentication-context']).toBeTruthy();
      expect(operation['x-cookie-and-session-behavior']).toBeTruthy();
      if (requestSchema) {
        expect(operation.requestBody?.content?.['application/json']?.schema).toEqual({
          $ref: `#/components/schemas/${requestSchema}`,
        });
      }
      const successStatus = successStatuses.get(path);
      const success = operation.responses[successStatus];
      expect(success, `${method} ${path} has success envelope`).toBeDefined();
      expect(success.content?.['application/json']?.schema?.allOf?.[0]).toEqual({
        $ref: '#/components/schemas/SuccessEnvelope',
      });
      expect(success.content['application/json'].schema.allOf[1].properties.data).toEqual({
        $ref: `#/components/schemas/${responseSchema}`,
      });
      expect(success.headers?.['Cache-Control']?.schema).toEqual({ type: 'string' });
      expect(success.headers?.Pragma?.schema).toEqual({ type: 'string' });
      expect(operation.responses['400']).toBeDefined();
      expect(operation.responses['401']).toBeDefined();
      expect(operation.responses['500']).toBeDefined();
      for (const status of ['400', '401', '500']) {
        const error = resolveLocalReference(specification, operation.responses[status].$ref);
        expect(error, `${method} ${path} ${status} error response`).toBeDefined();
        expect(error.headers?.['Cache-Control']?.schema).toEqual({ type: 'string' });
        expect(error.headers?.Pragma?.schema).toEqual({ type: 'string' });
        expect(
          (operation.responses[status]['x-error-codes'] ?? error['x-error-codes'])?.length,
          `${method} ${path} ${status} error codes`,
        ).toBeGreaterThan(0);
      }
      if (['post', 'put', 'patch', 'delete'].includes(method)) {
        expect(operation.parameters).toContainEqual(
          expect.objectContaining({ $ref: '#/components/parameters/CsrfToken' }),
        );
        expect(operation.parameters).toContainEqual(
          expect.objectContaining({ $ref: '#/components/parameters/TrustedOrigin' }),
        );
      }
      if (sessionCookiePaths.includes(path)) {
        expect(success.headers?.['Set-Cookie']?.schema).toEqual({ type: 'string' });
      }
    }

    expect(specification.components.schemas.AdminRegistration.properties.password).toMatchObject({
      minLength: 15,
      'x-minUnicodeCodePoints': 15,
      'x-maxUtf8Bytes': 72,
    });
    expect(specification.components.schemas.AdminReset.properties.newPassword).toMatchObject({
      minLength: 15,
      'x-minUnicodeCodePoints': 15,
      'x-maxUtf8Bytes': 72,
    });
    expect(specification.components.schemas.AdminLogin.properties.password).toMatchObject({
      minLength: 1,
    });
    expect(specification.components.schemas.AdminPublicUser.properties.role).toEqual({
      const: 'admin',
    });
    expect(specification.components.schemas.AdminRegistration.required).toEqual([
      'name',
      'email',
      'password',
    ]);
    expect(specification.components.schemas.AdminRegistration.additionalProperties).toBe(false);
    expect(specification.components.schemas.AdminLogin.properties.password).not.toHaveProperty(
      'minLength',
      15,
    );
    expect(specification.components.schemas.AdminProfilePatch.properties).toEqual({
      name: expect.any(Object),
    });
    expect(specification.components.schemas.AdminRecoveryVerify.properties.otp.pattern).toBe(
      '^\\d{6}$',
    );
    expect(specification.paths['/api/v1/admin/auth/password'].put.parameters).toContainEqual(
      expect.objectContaining({ $ref: '#/components/parameters/CsrfToken' }),
    );
    expect(specification.paths['/api/v1/admin/auth/register'].post.responses['409']).toBeDefined();
    expect(specification.paths['/api/v1/admin/auth/register'].post.responses['403']).toBeDefined();
    expect(specification.paths['/api/v1/admin/auth/login'].post.responses['429']).toBeDefined();
    expect(
      resolveLocalReference(
        specification,
        specification.paths['/api/v1/admin/auth/login'].post.responses['429'].$ref,
      ).headers['Retry-After'],
    ).toBeDefined();
    expect(specification.paths['/api/v1/admin/auth/password/reset'].post.security).toEqual([
      { AdminPreAuthCookie: [], AdminResetCookie: [] },
    ]);
    expect(specification.paths['/api/v1/admin/auth/logout'].post.requestBody.required).toBe(false);
    expect(
      specification.paths['/api/v1/admin/auth/csrf'].get['x-context-dependent-security'],
    ).toBeDefined();
    expect(specification.paths['/api/v1/admin/auth/refresh'].post.security).toEqual([
      { AdminRefreshCookie: [] },
    ]);
    expect(specification.paths['/api/v1/admin/auth/login'].post.security).toEqual([
      { AdminPreAuthCookie: [] },
    ]);
    expect(specification.paths['/api/v1/admin/users/me'].get.security).toEqual([
      { AdminSessionCookie: [] },
    ]);
    expect(
      resolveLocalReference(
        specification,
        specification.paths['/api/v1/admin/auth/register'].post.responses['403'].$ref,
      )['x-error-codes'],
    ).toContain('ADMIN_REGISTRATION_NOT_ALLOWED');
    expect(
      resolveLocalReference(
        specification,
        specification.paths['/api/v1/admin/auth/login'].post.responses['429'].$ref,
      )['x-error-codes'],
    ).toContain('RATE_LIMIT_EXCEEDED');
    expect(
      resolveLocalReference(
        specification,
        specification.paths['/api/v1/admin/auth/refresh'].post.responses['401'].$ref,
      ).headers['Set-Cookie'],
    ).toBeDefined();
    expect(specification.components.schemas.AdminOtp.properties.otp.pattern).toBe('^\\d{6}$');
    expect(specification.components.schemas.AdminResend.properties.challengeId.pattern).toBe(
      '^[A-Za-z0-9_-]{32,128}$',
    );
    expect(
      specification.paths['/api/v1/admin/auth/register'].post['x-rate-limit-policy'],
    ).toContain('60-second resend cooldown');
    expect(
      specification.paths['/api/v1/admin/auth/password/reset/verify'].post['x-otp-policy'],
    ).toContain('300 seconds');
    expect(
      specification.paths['/api/v1/admin/auth/login'].post.responses['401']['x-error-codes'],
    ).toContain('AUTHENTICATION_FAILED');
    expect(
      specification.paths['/api/v1/admin/auth/csrf'].get.responses['403']['x-error-codes'],
    ).toContain('CSRF_INVALID');
  });

  it('verifies the 22 source-backed administrator catalog operations and concurrency rules', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const expected = [
      ['post', '/api/v1/admin/categories', 'CatalogCategoryCreate'],
      ['get', '/api/v1/admin/categories'],
      ['get', '/api/v1/admin/categories/{categoryId}'],
      ['patch', '/api/v1/admin/categories/{categoryId}', 'CatalogCategoryPatch'],
      ['delete', '/api/v1/admin/categories/{categoryId}'],
      ['patch', '/api/v1/admin/categories/{categoryId}/status', 'CatalogStatus'],
      ['post', '/api/v1/admin/ingredients', 'CatalogIngredientCreate'],
      ['get', '/api/v1/admin/ingredients'],
      ['get', '/api/v1/admin/ingredients/{ingredientId}'],
      ['patch', '/api/v1/admin/ingredients/{ingredientId}', 'CatalogIngredientPatch'],
      ['delete', '/api/v1/admin/ingredients/{ingredientId}'],
      ['patch', '/api/v1/admin/ingredients/{ingredientId}/status', 'CatalogStatus'],
      ['post', '/api/v1/admin/products', 'CatalogProductCreate'],
      ['get', '/api/v1/admin/products'],
      ['get', '/api/v1/admin/products/{productId}'],
      ['patch', '/api/v1/admin/products/{productId}', 'CatalogProductPatch'],
      ['delete', '/api/v1/admin/products/{productId}'],
      ['patch', '/api/v1/admin/products/{productId}/status', 'CatalogStatus'],
      ['post', '/api/v1/admin/products/{productId}/variants', 'CatalogVariantCreate'],
      ['patch', '/api/v1/admin/products/{productId}/variants/{variantId}', 'CatalogVariantPatch'],
      ['delete', '/api/v1/admin/products/{productId}/variants/{variantId}'],
      ['patch', '/api/v1/admin/products/{productId}/variants/{variantId}/status', 'CatalogStatus'],
    ];
    const names = new Set();
    for (const [method, path, requestSchema] of expected) {
      const operation = specification.paths[path]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation['x-contract-status']).toBe('complete');
      expect(operation['x-authentication-context']).toBe('administrator');
      expect(operation['x-cache-control']).toBe('private, no-store');
      expect(operation.operationId).toBeTruthy();
      names.add(operation.operationId);
      if (requestSchema) {
        expect(operation.requestBody?.content?.['application/json']?.schema).toEqual({
          $ref: `#/components/schemas/${requestSchema}`,
        });
      }
      if (
        ['patch', 'delete'].includes(method) ||
        (method === 'post' && path.endsWith('/variants'))
      ) {
        expect(operation.parameters).toContainEqual(
          expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
        );
        expect(operation.responses['428']).toBeDefined();
      }
      if (method !== 'get') {
        expect(operation.parameters).toContainEqual(
          expect.objectContaining({ $ref: '#/components/parameters/CsrfToken' }),
        );
      }
      if (method !== 'get') expect(operation.responses['409']).toBeDefined();
    }
    expect(names.size).toBe(22);
    expect(specification.components.schemas.CatalogProductCreate.required).toEqual([
      'name',
      'categoryId',
      'type',
    ]);
    expect(specification.components.schemas.CatalogVariantCreate.properties.pricePaise).toEqual({
      type: 'integer',
      minimum: 1,
      maximum: 10_000_000,
    });
    expect(
      specification.components.schemas.CatalogIngredientCreate.properties.dimension.enum,
    ).toEqual(['mass', 'volume', 'count']);
  });

  it('keeps the phased administrator completion inventory exact', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const operations = specOperations(specification);
    const admin = operations.filter(({ path }) => path.startsWith('/api/v1/admin/'));
    expect(operations).toHaveLength(184);
    expect(admin).toHaveLength(107);
    expect(
      admin.filter(({ operation }) => operation['x-contract-status'] === 'complete'),
    ).toHaveLength(43);
    expect(
      admin.filter(
        ({ operation }) =>
          operation['x-contract-status'] === 'complete' &&
          operation['x-contract-source']?.includes('auth'),
      ),
    ).toHaveLength(15);
    expect(
      admin.filter(
        ({ operation }) =>
          operation['x-contract-status'] === 'complete' &&
          operation['x-contract-source']?.includes('adminCatalog.routes.js'),
      ),
    ).toHaveLength(28);
    expect(
      admin.filter(({ operation }) => operation['x-contract-status'] === 'inventory-only'),
    ).toHaveLength(64);
  });

  it('documents the additive atomic product publication and initial category status', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const publication = specification.paths['/api/v1/admin/products/publish'].post;
    expect(publication.operationId).toBe('adminPublishProduct');
    expect(publication.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
    );
    expect(publication.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/CatalogProductPublish',
    });
    expect(publication.responses['201']).toBeDefined();
    expect(publication['x-concurrency']).toContain('idempotent replay');
    expect(specification.components.schemas.CatalogProductPublish.allOf[1].required).toEqual([
      'dietaryClassification',
      'allergenInformation',
      'variants',
    ]);
    expect(specification.components.schemas.CatalogCategoryCreate.properties.status.enum).toEqual([
      'active',
      'inactive',
    ]);
  });

  it('documents staged media upload, versioned attachment, private preview, and public serving', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const upload = specification.paths['/api/v1/admin/catalog/media'].post;
    expect(upload.requestBody.content['multipart/form-data'].schema.required).toEqual(['image']);
    expect(upload.parameters).toContainEqual(
      expect.objectContaining({ $ref: '#/components/parameters/CsrfToken' }),
    );
    expect(upload['x-business-error-codes']).toContain('INVALID_IMAGE_CONTENT');
    const attach = specification.paths['/api/v1/admin/catalog/media/{assetId}/attachment'].post;
    expect(attach.parameters).toContainEqual(
      expect.objectContaining({ name: 'If-Match', required: true }),
    );
    expect(attach.requestBody.content['application/json'].schema.required).toEqual([
      'resourceType',
      'resourceId',
    ]);
    expect(
      specification.paths['/api/v1/catalog/media/{assetId}'].get.responses['200'].content,
    ).toHaveProperty('image/webp');
  });

  it('keeps customer and public contract completion evidence separate from route inventory', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const operations = specOperations(specification);
    const customerAndPublic = operations.filter(({ path }) => !path.startsWith('/api/v1/admin/'));

    // This scope count is an inventory cross-check; completion is checked operation by operation below.
    expect(customerAndPublic).toHaveLength(77);
    expect(
      customerAndPublic.every(({ operation }) => operation['x-contract-status'] === 'complete'),
    ).toBe(true);

    for (const { path, method, operation } of customerAndPublic) {
      if (operation['x-contract-status'] !== 'complete') continue;
      const successResponses = Object.entries(operation.responses ?? {}).filter(([status]) =>
        /^2\d\d$/u.test(status),
      );
      expect(
        successResponses.length,
        `${method.toUpperCase()} ${path} success response`,
      ).toBeGreaterThan(0);
      for (const [status, response] of successResponses) {
        const schema = Object.values(response.content ?? {})[0]?.schema;
        if (status === '204' || !response.content) continue;
        expect(schema, `${method.toUpperCase()} ${path} ${status} schema`).toBeDefined();
        expect(schema).not.toEqual({ $ref: '#/components/schemas/SuccessEnvelope' });
        expect(schema).not.toEqual({ $ref: '#/components/schemas/GenericSuccessResponse' });
      }
      expect(operation['x-contract-source']).toBeTruthy();
      if (operation['x-contract-source'] === 'src/app.js') {
        expect(['/api/v1/health', '/api/v1/ready']).toContain(path);
      }
      expect(operation['x-unresolved-contract']).toBeUndefined();
    }
  });

  it('requires complete address, delivery estimate, and cart contracts', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const expected = [
      ['get', '/api/v1/users/me/addresses'],
      ['post', '/api/v1/users/me/addresses'],
      ['get', '/api/v1/users/me/addresses/{addressId}'],
      ['patch', '/api/v1/users/me/addresses/{addressId}'],
      ['delete', '/api/v1/users/me/addresses/{addressId}'],
      ['put', '/api/v1/users/me/addresses/{addressId}/default'],
      ['post', '/api/v1/users/me/addresses/{addressId}/delivery-estimate'],
      ['get', '/api/v1/users/me/cart'],
      ['delete', '/api/v1/users/me/cart'],
      ...[
        'activity',
        'daily',
        'weekly/review',
        'weekly',
        'combos/review',
        'combos',
        'commercial-review',
        'commercial-acknowledgments',
        'reschedule/preview',
        'reschedule',
        'delivery-estimate',
        'delivery-acknowledgment',
        'readiness',
      ].map((suffix) => ['post', `/api/v1/users/me/cart/${suffix}`]),
      ['patch', '/api/v1/users/me/cart/lines/{lineId}'],
      ['delete', '/api/v1/users/me/cart/lines/{lineId}'],
      ['put', '/api/v1/users/me/cart/address'],
      ['delete', '/api/v1/users/me/cart/address'],
    ];

    expect(expected).toHaveLength(26);
    for (const [method, path] of expected) {
      const operation = specification.paths[path]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation['x-contract-status'], `${method.toUpperCase()} ${path}`).toBe('complete');
      expect(operation['x-unresolved-contract']).toBeUndefined();
      const successful = Object.entries(operation.responses).filter(([status]) =>
        /^2\d\d$/u.test(status),
      );
      expect(successful.length).toBeGreaterThan(0);
      for (const [status, response] of successful) {
        expect(
          response.content?.['application/json']?.schema,
          `${method.toUpperCase()} ${path} ${status}`,
        ).toBeDefined();
      }
    }

    for (const path of [
      '/api/v1/users/me/addresses',
      '/api/v1/users/me/addresses/{addressId}',
      '/api/v1/users/me/addresses/{addressId}/default',
    ]) {
      for (const method of ['post', 'patch', 'delete', 'put']) {
        const operation = specification.paths[path]?.[method];
        if (!operation) continue;
        expect(operation.parameters).toContainEqual(
          expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
        );
      }
    }

    const cartMutation = specification.paths['/api/v1/users/me/cart/daily'].post;
    expect(cartMutation.parameters).toContainEqual(
      expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
    );
    expect(cartMutation.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
    );
    expect(specification.components.schemas.CartLine.oneOf).toHaveLength(3);
    expect(specification.components.schemas.CartData.properties.advisory).toEqual({ const: true });
    expect(specification.components.schemas.CartData.properties.capacityReserved).toEqual({
      const: false,
    });
  });

  it('requires checkout, purchase, and customer cancellation contracts', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const expected = [
      ['post', '/api/v1/users/me/checkout/review'],
      ['post', '/api/v1/users/me/purchases'],
      ['get', '/api/v1/users/me/purchases'],
      ['get', '/api/v1/users/me/purchases/active'],
      ['get', '/api/v1/users/me/purchases/by-number/{orderNumber}'],
      ['get', '/api/v1/users/me/purchases/{orderId}'],
      ['post', '/api/v1/users/me/purchases/{orderId}/cancellations/preview'],
      ['post', '/api/v1/users/me/purchases/{orderId}/cancellations'],
    ];
    for (const [method, path] of expected) {
      const operation = specification.paths[path]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation['x-contract-status']).toBe('complete');
      expect(operation['x-unresolved-contract']).toBeUndefined();
      expect(
        Object.entries(operation.responses).some(
          ([status, response]) =>
            /^2\d\d$/u.test(status) && response.content?.['application/json']?.schema !== undefined,
        ),
      ).toBe(true);
    }
    expect(specification.paths['/api/v1/users/me/checkout/review'].post.parameters).toContainEqual(
      expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
    );
    expect(specification.paths['/api/v1/users/me/purchases'].post.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
    );
    expect(specification.components.schemas.CancellationPreviewData.oneOf).toHaveLength(2);
    const detail = specification.components.schemas.PurchaseDetailData;
    expect(detail.required).toContain('items');
    expect(detail.properties.items.items).toEqual({
      $ref: '#/components/schemas/CustomerHistoricalPurchaseLine',
    });
    expect(specification.components.schemas.CustomerHistoricalPurchaseLine.oneOf).toHaveLength(3);
    expect(
      specification.components.schemas.CustomerHistoricalProductSnapshot.properties,
    ).not.toHaveProperty('productId');
    expect(
      specification.components.schemas.CustomerHistoricalProductSnapshot.properties,
    ).not.toHaveProperty('ingredients');
  });
});
