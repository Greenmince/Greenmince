export function normalizeApiError(result, fallbackRequestId) {
  const payload = result?.data;
  const body = payload && typeof payload === 'object' ? payload : {};
  return {
    status: result?.status ?? 'NETWORK_ERROR',
    code: typeof body.code === 'string' ? body.code : undefined,
    message:
      typeof body.message === 'string' ? body.message : 'The request could not be completed.',
    requestId:
      (typeof body.requestId === 'string' && body.requestId) || fallbackRequestId || undefined,
    data: body,
  };
}

export function unwrapEnvelope(result) {
  if (result?.data && typeof result.data === 'object' && 'success' in result.data) {
    if (result.data.success === false) return { error: normalizeApiError(result) };
    if (result.data.pagination) {
      return {
        ...result,
        data: { items: result.data.data ?? [], pagination: result.data.pagination },
      };
    }
    return { ...result, data: result.data.data ?? result.data };
  }
  return result;
}
