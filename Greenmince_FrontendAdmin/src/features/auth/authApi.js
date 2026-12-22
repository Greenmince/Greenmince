import { baseApi } from '../../state/baseApi.js';
import {
  clearPrivateContext,
  invalidateEpoch,
  takeCredential,
} from '../../state/privateContext.js';
import { sessionAuthenticated, sessionUnauthenticated } from '../../state/sessionSlice.js';

const authApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    registerAdmin: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/register', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
      async onQueryStarted(_arg, { queryFulfilled }) {
        try {
          await queryFulfilled;
        } catch {
          /* Registration errors stay local to the form. */
        }
      },
    }),
    login: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/login', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          invalidateEpoch();
          dispatch(sessionAuthenticated(data.user));
        } catch {
          /* Login errors are returned to the form. */
        }
      },
    }),
    verifyRegistration: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/register/verify', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          invalidateEpoch();
          dispatch(sessionAuthenticated(data.user));
        } catch {
          /* OTP errors are returned to the form. */
        }
      },
    }),
    resendRegistration: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/register/resend', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
    }),
    forgotPassword: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/password/forgot', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
    }),
    resendReset: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/password/reset/resend', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
    }),
    verifyReset: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/password/reset/verify', method: 'POST', body }, api, {
              csrfContext: 'preauth',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
    }),
    resetPassword: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        if (!body) return { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
        const result = await baseQuery(
          { url: '/admin/auth/password/reset', method: 'POST', body },
          api,
          { csrfContext: 'preauth' },
        );
        if (result.error) return result;
        clearPrivateContext();
        api.dispatch(sessionUnauthenticated());
        try {
          await api.dispatch(baseApi.endpoints.preparePreauth.initiate()).unwrap();
          return result;
        } catch {
          return {
            error: {
              status: 'CUSTOM_ERROR',
              error:
                'Password reset completed, but sign-in security setup did not finish. Refresh this page before signing in.',
            },
          };
        }
      },
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } finally {
          dispatch(sessionUnauthenticated());
          dispatch(baseApi.util.resetApiState());
        }
      },
    }),
    changePassword: builder.mutation({
      async queryFn(key, api, extra, baseQuery) {
        const body = takeCredential(key);
        return body
          ? baseQuery({ url: '/admin/auth/password', method: 'PUT', body }, api, {
              csrfContext: 'session',
            })
          : { error: { status: 'CUSTOM_ERROR', error: 'Credential expired.' } };
      },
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
    logoutAll: builder.mutation({
      query: () => ({ url: '/admin/auth/logout-all', method: 'POST', body: {} }),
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

export const {
  useRegisterAdminMutation,
  useLoginMutation,
  useVerifyRegistrationMutation,
  useResendRegistrationMutation,
  useForgotPasswordMutation,
  useResendResetMutation,
  useVerifyResetMutation,
  useResetPasswordMutation,
  useChangePasswordMutation,
  useLogoutAllMutation,
} = authApi;

export const adminAuthApi = authApi;
