import { describe, expect, it } from 'vitest';
import { mapCatalogError } from '../../src/features/catalog/catalogErrors.js';

describe('catalog error presentation', () => {
  it('does not present a missing upload route as a missing catalog record', () => {
    expect(
      mapCatalogError({
        status: 404,
        data: {
          code: 'ROUTE_NOT_FOUND',
          message: 'Route not found',
          requestId: 'e3833bae-43a6-4956-82df-8bc66ab0a1f6',
        },
      }),
    ).toMatchObject({
      code: 'ROUTE_NOT_FOUND',
      message: 'This catalog action is currently unavailable. Please try again or contact support.',
      requestId: 'e3833bae-43a6-4956-82df-8bc66ab0a1f6',
    });
  });

  it('keeps resource-not-found feedback distinct from route-not-found feedback', () => {
    expect(mapCatalogError({ status: 404, data: { code: 'RESOURCE_NOT_FOUND' } }).message).toMatch(
      /catalog record could not be found/u,
    );
  });
});
