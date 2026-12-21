import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { apiBaseUrl } from '../../config/env.js';
import { sessionAuthenticated, sessionUnauthenticated } from '../slices/sessionSlice.js';
import { normalizeApiError, unwrapEnvelope } from './error.js';
import {
  clearCsrfToken,
  getCsrfToken,
  getRefreshPromise,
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
  if (token) setCsrfToken(token, context);
  return result;
}

async function refreshSession(api, extraOptions) {
  const csrfResult = await bootstrapCsrf('session', api, extraOptions);
  if (csrfResult.error) return csrfResult;
  const result = await rawBaseQuery(
    { url: '/auth/refresh', method: 'POST', body: {} },
    api,
    extraOptions,
  );
  const token = result?.data?.data?.csrfToken;
  if (token) setCsrfToken(token, 'session');
  return result;
}

const getMethod = (args) =>
  (typeof args === 'string' ? 'GET' : (args.method ?? 'GET')).toUpperCase();
const isSafeRead = (args) => ['GET', 'HEAD'].includes(getMethod(args));

export const baseQueryWithSession = async (args, api, extraOptions = {}) => {
  const method = getMethod(args);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !getCsrfToken()) {
    const context = api.getState().session.status === 'authenticated' ? 'session' : 'preauth';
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

  let result = await rawBaseQuery(args, api, extraOptions);
  const rotatedToken = result?.data?.data?.csrfToken;
  if (rotatedToken) setCsrfToken(rotatedToken, 'session');

  if (result.error) {
    const error = normalizeApiError(
      result.error,
      result.meta?.response?.headers?.get('x-request-id'),
    );
    const url = typeof args === 'string' ? args : args.url;
    if (
      error.status === 401 &&
      api.getState().session.status === 'authenticated' &&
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
        api.dispatch(sessionUnauthenticated());
        api.dispatch(baseApi.util.resetApiState());
        return {
          error: normalizeApiError(
            refreshed.error,
            refreshed.meta?.response?.headers?.get('x-request-id'),
          ),
        };
      }
    }
    return { error };
  }

  const user = result.data?.data?.user;
  if (user && rotatedToken) {
    api.dispatch(baseApi.util.resetApiState());
    api.dispatch(sessionAuthenticated(user));
  }
  return unwrapEnvelope(result);
};

export const baseApi = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithSession,
  tagTypes: ['Session'],
  endpoints: (builder) => ({
    initializeSession: builder.query({
      async queryFn(_arg, api, extraOptions) {
        const csrf = await bootstrapCsrf('session', api, extraOptions);
        if (csrf.error) {
          clearCsrfToken();
          api.dispatch(sessionUnauthenticated());
          return { data: null };
        }
        const result = await rawBaseQuery('/users/me', api, extraOptions);
        if (result.error) {
          clearCsrfToken();
          api.dispatch(sessionUnauthenticated());
          return { data: null };
        }
        const user = result.data?.data?.user ?? result.data?.data;
        api.dispatch(sessionAuthenticated(user));
        return { data: user };
      },
      providesTags: ['Session'],
    }),
    logout: builder.mutation({
      query: () => ({ url: '/auth/logout', method: 'POST', body: {} }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } finally {
          clearCsrfToken();
          dispatch(sessionUnauthenticated());
          dispatch(baseApi.util.resetApiState());
        }
      },
    }),
  }),
});

export const { useInitializeSessionQuery, useLogoutMutation } = baseApi;
