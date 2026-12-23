import { describe, expect, it } from 'vitest';
import { projectCatalogImage, publicCatalogMediaUrl } from '../../../src/utils/catalog/mediaUrl.js';

describe('catalog media URL projection', () => {
  it('projects URLs only for server-generated registered media IDs', () => {
    const id = 'gm_eaa11234-5678-4234-8123-123456789abc';
    expect(publicCatalogMediaUrl(id)).toBe(`/api/v1/catalog/media/${id}`);
    expect(projectCatalogImage({ assetId: id, altText: 'Carrot' })).toEqual({
      assetId: id,
      altText: 'Carrot',
      url: `/api/v1/catalog/media/${id}`,
    });
  });

  it.each(['legacy/catalog-image', 'eaa11234-5678-4234-8123-123456789abc', '../outside.webp'])(
    'preserves legacy or unsafe metadata without synthesizing a URL: %s',
    (assetId) => {
      expect(publicCatalogMediaUrl(assetId)).toBeUndefined();
      expect(projectCatalogImage({ assetId, altText: '' })).toEqual({ assetId, altText: '' });
    },
  );

  it('keeps absent images absent for the existing frontend fallback', () => {
    expect(projectCatalogImage(null)).toBeNull();
  });
});
