export function publicCatalogMediaUrl(assetId) {
  return typeof assetId === 'string' && /^gm_[0-9a-f-]{36}$/iu.test(assetId)
    ? `/api/v1/catalog/media/${assetId}`
    : undefined;
}

export function projectCatalogImage(image) {
  if (!image) return null;
  const url = publicCatalogMediaUrl(image.assetId);
  return { ...image, ...(url ? { url } : {}) };
}
