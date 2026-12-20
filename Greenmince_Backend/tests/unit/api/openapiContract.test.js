import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';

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
  it('matches every explicitly registered auth-enabled method and mounted path', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const actual = registeredOperations(createApp({ configuration: configuration(true) }))
      .map(({ method, path }) => `${method} ${normalizeExpressPath(path)}`)
      .sort();
    const documented = specOperations(specification)
      .map(({ method, path }) => `${method} ${path}`)
      .sort();

    expect(actual).toHaveLength(177);
    expect(new Set(actual).size).toBe(actual.length);
    expect(documented).toEqual(actual);
  });

  it('documents the smaller public-only inventory when authentication is disabled', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const actual = registeredOperations(createApp({ configuration: configuration(false) }))
      .map(({ method, path }) => `${method} ${normalizeExpressPath(path)}`)
      .sort();
    const conditional = specification['x-conditional-route-registration'];
    expect(actual).toHaveLength(16);
    expect(conditional.authenticationEnabled.handlerCount).toBe(177);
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

  it('keeps customer and public contract completion evidence separate from route inventory', async () => {
    const specification = JSON.parse(await readFile(specificationPath, 'utf8'));
    const operations = specOperations(specification);
    const customerAndPublic = operations.filter(({ path }) => !path.startsWith('/api/v1/admin/'));

    // This scope count is an inventory cross-check; completion is checked operation by operation below.
    expect(customerAndPublic).toHaveLength(76);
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
        const schema = response.content?.['application/json']?.schema;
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
