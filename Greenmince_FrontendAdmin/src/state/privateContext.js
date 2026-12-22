let csrf = null;
let csrfContext = null;
let refreshInFlight;
let epoch = 0;
let sequence = 0;
const transient = new Map();

export const getCsrf = () => csrf;
export const getCsrfContext = () => csrfContext;
export const setCsrf = (value, context) => {
  csrf = value;
  csrfContext = context;
};
export const clearCsrf = () => {
  csrf = null;
  csrfContext = null;
};
export const getEpoch = () => epoch;
export const invalidateEpoch = () => {
  epoch += 1;
};
export const getRefresh = () => refreshInFlight;
export const setRefresh = (value) => {
  refreshInFlight = value;
};

export function stashCredential(value) {
  sequence += 1;
  const key = `credential-${sequence}`;
  transient.set(key, value);
  return key;
}

export function takeCredential(key) {
  const value = transient.get(key);
  transient.delete(key);
  return value;
}

export const readTransientValue = (key) => transient.get(key);
export const forgetTransientValue = (key) => transient.delete(key);

export function clearPrivateContext() {
  transient.clear();
  clearCsrf();
  invalidateEpoch();
}
