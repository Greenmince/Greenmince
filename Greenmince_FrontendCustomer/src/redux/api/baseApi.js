import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { apiBaseUrl } from '../../config/env.js';
import { sessionAuthenticated, sessionUnauthenticated } from '../slices/sessionSlice.js';
import { normalizeApiError, unwrapEnvelope } from './error.js';
import {
  clearCsrfToken,
  getCsrfToken,
  getCsrfContext,
  getCsrfExpiresAt,
  getAuthOperationEpoch,
  getRefreshPromise,
  getSessionEpoch,
  invalidateSessionEpoch,
  setCsrfToken,
  setRefreshPromise,
} from './session.js';

const rawBaseQuery = fetchBaseQuery({
  baseUrl: `${apiBaseUrl}/api/v1`,
  credentials: 'include',
  prepareHeaders(headers) {
    if (getCsrfToken()) headers.set('X-CSRF-Token', getCsrfToken());
    headers.set('Accept', 'application/json');
    return headers;
  },
});

async function bootstrapCsrf(context, api, extraOptions) {
  const result = await rawBaseQuery({ url: `/auth/csrf?context=${context}` }, api, extraOptions);
  const token = result?.data?.data?.csrfToken;
  const expiresAt = result?.data?.data?.expiresAt;
  if (token) setCsrfToken(token, context, expiresAt);
  return result;
}

async function refreshSession(api, extraOptions) {
  const epoch = getSessionEpoch();
  const csrfResult = await bootstrapCsrf('session', api, extraOptions);
  if (epoch !== getSessionEpoch()) {
    return { error: { status: 'CUSTOM_ERROR', error: 'Session changed during refresh.' } };
  }
  if (csrfResult.error) return csrfResult;
  const result = await rawBaseQuery(
    { url: '/auth/refresh', method: 'POST', body: {} },
    api,
    extraOptions,
  );
  if (epoch !== getSessionEpoch()) {
    return { error: { status: 'CUSTOM_ERROR', error: 'Session changed during refresh.' } };
  }
  const token = result?.data?.data?.csrfToken;
  if (token) setCsrfToken(token, 'session');
  return result;
}

const getMethod = (args) =>
  (typeof args === 'string' ? 'GET' : (args.method ?? 'GET')).toUpperCase();
const isSafeRead = (args) => ['GET', 'HEAD'].includes(getMethod(args));

export const baseQueryWithSession = async (args, api, extraOptions = {}) => {
  const method = getMethod(args);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const context =
      extraOptions.csrfContext ??
      (api.getState().session.status === 'authenticated' ? 'session' : 'preauth');
    const expiresAt = getCsrfExpiresAt();
    const csrfNearExpiry = Number.isFinite(expiresAt) && expiresAt <= Date.now() + 5_000;
    const preauthExpiryUnknown = context === 'preauth' && !Number.isFinite(expiresAt);
    if (getCsrfContext() !== context || csrfNearExpiry || preauthExpiryUnknown) {
      const csrfResult = await bootstrapCsrf(context, api, extraOptions);
      if (csrfResult.error) {
        return {
          error: normalizeApiError(
            csrfResult.error,
            csrfResult.meta?.response?.headers?.get('x-request-id'),
          ),
        };
      }
    }
  }

  let result = await rawBaseQuery(args, api, extraOptions);
  const rotatedToken = result?.data?.data?.csrfToken;
  const authOperationIsCurrent =
    extraOptions.authOperationEpoch === undefined ||
    extraOptions.authOperationEpoch === getAuthOperationEpoch();
  if (rotatedToken && authOperationIsCurrent) setCsrfToken(rotatedToken, 'session');

  if (result.error) {
    const error = normalizeApiError(
      result.error,
      result.meta?.response?.headers?.get('x-request-id'),
    );
    const url = typeof args === 'string' ? args : args.url;
    if (
      error.status === 401 &&
      api.getState().session.status === 'authenticated' &&
      extraOptions.csrfContext !== 'preauth' &&
      url !== '/auth/refresh'
    ) {
      let refreshPromise = getRefreshPromise();
      if (!refreshPromise) {
        refreshPromise = refreshSession(api, extraOptions);
        setRefreshPromise(refreshPromise);
        refreshPromise.finally(() => setRefreshPromise(undefined));
      }
      const refreshed = await refreshPromise;
      if (!refreshed.error && isSafeRead(args)) {
        const replay = await rawBaseQuery(args, api, extraOptions);
        if (!replay.error) return unwrapEnvelope(replay);
        return {
          error: normalizeApiError(
            replay.error,
            replay.meta?.response?.headers?.get('x-request-id'),
          ),
        };
      }
      if (refreshed.error) {
        clearCsrfToken();
        invalidateSessionEpoch();
        api.dispatch(sessionUnauthenticated());
        api.dispatch(baseApi.util.resetApiState());
        return {
          error: normalizeApiError(
            refreshed.error,
            refreshed.meta?.response?.headers?.get('x-request-id'),
          ),
        };
      }
      if (!refreshed.error && !isSafeRead(args)) return { error };
    }
    return { error };
  }

  const user = result.data?.data?.user;
  if (user && rotatedToken) {
    const currentOperation = extraOptions.authOperationEpoch;
    if (currentOperation === undefined || authOperationIsCurrent) {
      invalidateSessionEpoch();
      api.dispatch(sessionAuthenticated(user));
    }
  }
  return unwrapEnvelope(result);
};

export const baseApi = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithSession,
  tagTypes: ['Session', 'CustomerCart', 'CustomerAddressBook'],
  endpoints: (builder) => ({
    initializeSession: builder.query({
      async queryFn(_arg, api, extraOptions) {
        const epoch = getSessionEpoch();
        let result = await rawBaseQuery('/users/me', api, extraOptions);
        if (epoch !== getSessionEpoch()) return { data: null };
        if (result.error?.status === 401) {
          const csrf = await bootstrapCsrf('session', api, extraOptions);
          if (epoch !== getSessionEpoch()) return { data: null };
          if (!csrf.error) {
            const refreshed = await rawBaseQuery(
              { url: '/auth/refresh', method: 'POST', body: {} },
              api,
              extraOptions,
            );
            if (epoch !== getSessionEpoch()) return { data: null };
            if (!refreshed.error) {
              const token = refreshed.data?.data?.csrfToken;
              if (token) setCsrfToken(token, 'session');
              result = await rawBaseQuery('/users/me', api, extraOptions);
            }
          }
        }
        if (epoch !== getSessionEpoch()) return { data: null };
        if (result.error) {
          clearCsrfToken();
          invalidateSessionEpoch();
          api.dispatch(sessionUnauthenticated());
          return { data: null };
        }
        const user = result.data?.data?.user ?? result.data?.data;
        invalidateSessionEpoch();
        api.dispatch(sessionAuthenticated(user));
        return { data: user };
      },
      providesTags: ['Session'],
    }),
    preparePreauthContext: builder.mutation({
      async queryFn(_arg, api, extraOptions) {
        const result = await bootstrapCsrf('preauth', api, extraOptions);
        if (result.error) {
          return {
            error: normalizeApiError(
              result.error,
              result.meta?.response?.headers?.get('x-request-id'),
            ),
          };
        }
        return { data: result.data?.data };
      },
    }),
    logout: builder.mutation({
      query: () => ({ url: '/auth/logout', method: 'POST', body: {} }),
      extraOptions: { csrfContext: 'session' },
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } finally {
          clearCsrfToken();
          invalidateSessionEpoch();
          dispatch(sessionUnauthenticated());
          dispatch(baseApi.util.resetApiState());
        }
      },
    }),
  }),
});

export const { useInitializeSessionQuery, useLogoutMutation, usePreparePreauthContextMutation } =
  baseApi;
