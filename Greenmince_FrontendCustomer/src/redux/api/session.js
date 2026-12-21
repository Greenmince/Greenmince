let csrfToken;
let csrfContext;
let refreshPromise;

export const getCsrfToken = () => csrfToken;
export const setCsrfToken = (token, context = 'session') => {
  csrfToken = token;
  csrfContext = token ? context : undefined;
};
export const clearCsrfToken = () => {
  csrfToken = undefined;
  csrfContext = undefined;
};
export const getCsrfContext = () => csrfContext;
export const getRefreshPromise = () => refreshPromise;
export const setRefreshPromise = (promise) => {
  refreshPromise = promise;
};
