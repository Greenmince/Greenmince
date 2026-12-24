import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { apiBaseUrl } from '../config/env.js';
import { sessionAuthenticated, sessionUnauthenticated } from './sessionSlice.js';
import {
  clearPrivateContext,
  clearCsrf,
  getCsrf,
  getCsrfContext,
  getEpoch,
  getRefresh,
  invalidateEpoch,
  setCsrf,
  setRefresh,
} from './privateContext.js';

const rawQuery = fetchBaseQuery({
  baseUrl: `${apiBaseUrl || (import.meta.env.MODE === 'test' ? 'http://localhost:5000' : '')}/api/v1`,
  credentials: 'include',
  prepareHeaders(headers) {
    if (getCsrf()) headers.set('X-CSRF-Token', getCsrf());
    headers.set('Accept', 'application/json');
    return headers;
  },
});

const unwrap = (result) => {
  if (result.error) {
    const body = result.error.data;
    const backendError = body?.error;
    const retryAfter = result.meta?.response?.headers?.get('retry-after');
    return {
      error: {
        status: result.error.status,
        code: backendError?.code ?? body?.code,
        message:
          backendError?.message ??
          body?.message ??
          (typeof result.error.error === 'string' ? result.error.error : null) ??
          'The request could not be completed.',
        requestId: backendError?.requestId ?? body?.requestId,
        details: backendError?.details ?? body?.details,
        retryAfter,
      },
    };
  }
  if (result.data?.pagination) {
    return { data: { items: result.data.data ?? [], pagination: result.data.pagination } };
  }
  return { data: result.data?.data ?? result.data };
};

async function csrfBootstrap(context, api, extraOptions) {
  const result = await rawQuery(`/admin/auth/csrf?context=${context}`, api, extraOptions);
  const data = result.data?.data;
  if (data?.csrfToken) setCsrf(data.csrfToken, context);
  return result;
}

async function refreshSession(api, extraOptions) {
  const rotate = async (recheck) => {
    const startingEpoch = getEpoch();
    if (recheck) {
      const profile = await rawQuery('/admin/users/me', api, extraOptions);
      if (!profile.error) return profile;
    }
    const csrfResult = await csrfBootstrap('session', api, extraOptions);
    if (startingEpoch !== getEpoch() || csrfResult.error) return csrfResult;
    const result = await rawQuery(
      { url: '/admin/auth/refresh', method: 'POST', body: {} },
      api,
      extraOptions,
    );
    const token = result.data?.data?.csrfToken;
    if (token) setCsrf(token, 'session');
    return result;
  };
  if (globalThis.navigator?.locks?.request) {
    return globalThis.navigator.locks.request('greenmince-admin-auth-refresh', () => rotate(true));
  }
  return rotate(false);
}

async function queryWithSession(args, api, extraOptions = {}) {
  const requestEpoch = getEpoch();
  const method = (typeof args === 'string' ? 'GET' : (args.method ?? 'GET')).toUpperCase();
  const context =
    extraOptions.csrfContext ??
    (api.getState().adminSession.status === 'authenticated' ? 'session' : 'preauth');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && getCsrfContext() !== context) {
    const csrfResult = await csrfBootstrap(context, api, extraOptions);
    if (csrfResult.error) return unwrap(csrfResult);
  }
  const result = await rawQuery(args, api, extraOptions);
  if (requestEpoch !== getEpoch())
    return { error: { status: 'CUSTOM_ERROR', error: 'Authentication context changed.' } };
  const responseData = result.data?.data;
  if (responseData?.csrfToken && (context === 'session' || responseData.user))
    setCsrf(responseData.csrfToken, 'session');
  if (
    result.error?.status === 401 &&
    api.getState().adminSession.status === 'authenticated' &&
    extraOptions.csrfContext !== 'preauth' &&
    (typeof args === 'string' ? args : args.url) !== '/admin/auth/refresh'
  ) {
    let flight = getRefresh();
    if (!flight) {
      flight = refreshSession(api, extraOptions);
      setRefresh(flight);
      flight.then(
        () => setRefresh(undefined),
        () => setRefresh(undefined),
      );
    }
    const refreshed = await flight;
    if (!refreshed.error && ['GET', 'HEAD'].includes(method)) {
      const replay = await rawQuery(args, api, extraOptions);
      return unwrap(replay);
    }
    if (refreshed.error) {
      clearPrivateContext();
      api.dispatch(sessionUnauthenticated());
      api.dispatch(baseApi.util.resetApiState());
    }
  }
  if (result.error?.data?.error?.code === 'AUTH_CONTEXT_INVALID') clearCsrf();
  return unwrap(result);
}

export const baseApi = createApi({
  reducerPath: 'adminApi',
  baseQuery: queryWithSession,
  tagTypes: ['Session', 'Profile', 'Category', 'Ingredient', 'Product'],
  endpoints: (builder) => ({
    initializeSession: builder.query({
      async queryFn(_arg, api, extraOptions) {
        const start = getEpoch();
        const csrfResult = await csrfBootstrap('session', api, extraOptions);
        if (start !== getEpoch() || csrfResult.error) {
          if (!csrfResult.error) return { data: null };
        }
        let result = await rawQuery('/admin/users/me', api, extraOptions);
        if (start !== getEpoch()) return { data: null };
        if (result.error?.status === 401) {
          const refreshed = await refreshSession(api, extraOptions);
          if (start === getEpoch() && !refreshed.error)
            result = await rawQuery('/admin/users/me', api, extraOptions);
        }
        if (start !== getEpoch()) return { data: null };
        if (result.error) {
          clearPrivateContext();
          api.dispatch(sessionUnauthenticated());
          return { data: null };
        }
        const user = result.data?.data?.user;
        if (!user) return { data: null };
        invalidateEpoch();
        if (result.data?.data?.csrfToken) setCsrf(result.data.data.csrfToken, 'session');
        api.dispatch(sessionAuthenticated(user));
        return { data: user };
      },
      providesTags: ['Session'],
    }),
    preparePreauth: builder.mutation({
      async queryFn(_arg, api, extraOptions) {
        const result = await csrfBootstrap('preauth', api, extraOptions);
        return unwrap(result);
      },
    }),
    logout: builder.mutation({
      query: () => ({ url: '/admin/auth/logout', method: 'POST', body: {} }),
      extraOptions: { csrfContext: 'session' },
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } finally {
          clearPrivateContext();
          dispatch(sessionUnauthenticated());
          dispatch(baseApi.util.resetApiState());
        }
      },
    }),
  }),
});

export const { useInitializeSessionQuery, useLogoutMutation, usePreparePreauthMutation } = baseApi;
