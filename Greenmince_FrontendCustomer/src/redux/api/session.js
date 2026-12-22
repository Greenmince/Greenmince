let csrfToken;
let csrfContext;
let csrfExpiresAt;
let refreshPromise;
let sessionEpoch = 0;
let authOperationEpoch = 0;

export const getCsrfToken = () => csrfToken;
export const setCsrfToken = (token, context = 'session', expiresAt) => {
  csrfToken = token;
  csrfContext = token ? context : undefined;
  const parsedExpiry = typeof expiresAt === 'string' ? Date.parse(expiresAt) : expiresAt;
  csrfExpiresAt = token && Number.isFinite(parsedExpiry) ? parsedExpiry : undefined;
};
export const clearCsrfToken = () => {
  csrfToken = undefined;
  csrfContext = undefined;
  csrfExpiresAt = undefined;
};
export const getCsrfContext = () => csrfContext;
export const getCsrfExpiresAt = () => csrfExpiresAt;
export const getRefreshPromise = () => refreshPromise;
export const setRefreshPromise = (promise) => {
  refreshPromise = promise;
};
export const getSessionEpoch = () => sessionEpoch;
export const invalidateSessionEpoch = () => {
  sessionEpoch += 1;
};
export const getAuthOperationEpoch = () => authOperationEpoch;
export const advanceAuthOperationEpoch = () => {
  authOperationEpoch += 1;
  return authOperationEpoch;
};
