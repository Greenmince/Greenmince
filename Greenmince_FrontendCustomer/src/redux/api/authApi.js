import { useCallback } from 'react';
import { baseApi } from './baseApi.js';
import { clearCsrfToken, getAuthOperationEpoch, invalidateSessionEpoch } from './session.js';
import { sessionAuthenticated, sessionUnauthenticated } from '../slices/sessionSlice.js';
import { keepTransientAuthData, takeTransientAuthData } from './transientAuthData.js';

function clearPrivateSession(dispatch) {
  clearCsrfToken();
  invalidateSessionEpoch();
  dispatch(sessionUnauthenticated());
  dispatch(baseApi.util.resetApiState());
}

function clearResetSessionContext(dispatch) {
  clearCsrfToken();
  invalidateSessionEpoch();
  dispatch(sessionUnauthenticated());
  dispatch(baseApi.util.updateQueryData('initializeSession', undefined, () => null));
}

function secureMutation(builder, url, method = 'POST', extraOptions = {}, lifecycle = {}) {
  return builder.mutation({
    async queryFn(inputKey, api, options, baseQuery) {
      const body = takeTransientAuthData(inputKey);
      if (body === undefined && inputKey !== undefined) {
        return { error: { status: 'CUSTOM_ERROR', error: 'Authentication request expired.' } };
      }
      const result = await baseQuery(
        { url, method, ...(method === 'GET' ? {} : { body: body ?? {} }) },
        api,
        { ...options, authOperationEpoch: getAuthOperationEpoch() },
      );
      if (result.error) return result;
      lifecycle.beforeReturn?.(api.dispatch, result.data);
      return { data: { transientKey: keepTransientAuthData(result.data) } };
    },
    extraOptions,
    ...(lifecycle.onSuccess || lifecycle.onSettled
      ? {
          async onQueryStarted(_key, { dispatch, queryFulfilled }) {
            try {
              const { data } = await queryFulfilled;
              lifecycle.onSuccess?.(dispatch, data);
            } catch {
              // Failed security mutations do not revoke the current local session.
            } finally {
              lifecycle.onSettled?.(dispatch);
            }
          },
        }
      : {}),
  });
}

export const authApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    registerCustomer: secureMutation(builder, '/auth/register', 'POST', { csrfContext: 'preauth' }),
    resendRegistrationCode: secureMutation(builder, '/auth/register/resend', 'POST', {
      csrfContext: 'preauth',
    }),
    verifyRegistrationCode: secureMutation(builder, '/auth/register/verify', 'POST', {
      csrfContext: 'preauth',
    }),
    loginCustomer: secureMutation(builder, '/auth/login', 'POST', { csrfContext: 'preauth' }),
    forgotCustomerPassword: secureMutation(builder, '/auth/password/forgot', 'POST', {
      csrfContext: 'preauth',
    }),
    resendPasswordRecoveryCode: secureMutation(builder, '/auth/password/reset/resend', 'POST', {
      csrfContext: 'preauth',
    }),
    verifyPasswordRecoveryCode: secureMutation(builder, '/auth/password/reset/verify', 'POST', {
      csrfContext: 'preauth',
    }),
    resetCustomerPassword: secureMutation(
      builder,
      '/auth/password/reset',
      'POST',
      {
        csrfContext: 'preauth',
      },
      { beforeReturn: clearResetSessionContext },
    ),
    logoutEverywhere: secureMutation(
      builder,
      '/auth/logout-all',
      'POST',
      { csrfContext: 'session' },
      { onSettled: clearPrivateSession },
    ),
    updateCustomerProfile: secureMutation(
      builder,
      '/users/me',
      'PATCH',
      {
        csrfContext: 'session',
      },
      { onSuccess: (dispatch, data) => dispatch(sessionAuthenticated(data.user)) },
    ),
    changeCustomerPassword: secureMutation(
      builder,
      '/auth/password',
      'PUT',
      { csrfContext: 'session' },
      { onSuccess: clearPrivateSession },
    ),
    setCustomerPassword: secureMutation(
      builder,
      '/auth/password/set',
      'PUT',
      { csrfContext: 'session' },
      { onSuccess: clearPrivateSession },
    ),
    reauthenticateWithPassword: secureMutation(
      builder,
      '/auth/google/link/reauth/password',
      'POST',
      { csrfContext: 'session' },
    ),
    startGoogleChallenge: secureMutation(builder, '/auth/google/challenge', 'POST', {
      csrfContext: 'preauth',
    }),
    authenticateGoogle: secureMutation(builder, '/auth/google', 'POST', { csrfContext: 'preauth' }),
    verifyGoogleEmail: secureMutation(builder, '/auth/google/email/verify', 'POST', {
      csrfContext: 'preauth',
    }),
    resendGoogleEmail: secureMutation(builder, '/auth/google/email/resend', 'POST', {
      csrfContext: 'preauth',
    }),
    startGoogleReauthentication: secureMutation(builder, '/auth/google/reauth/challenge', 'POST', {
      csrfContext: 'session',
    }),
    verifyGoogleReauthentication: secureMutation(builder, '/auth/google/reauth/verify', 'POST', {
      csrfContext: 'session',
    }),
    startGoogleLinkChallenge: secureMutation(builder, '/auth/google/link/challenge', 'POST', {
      csrfContext: 'session',
    }),
    linkGoogleAccount: secureMutation(
      builder,
      '/auth/google/link',
      'POST',
      { csrfContext: 'session' },
      { onSuccess: clearPrivateSession },
    ),
    unlinkGoogleAccount: secureMutation(
      builder,
      '/auth/google/link',
      'DELETE',
      { csrfContext: 'session' },
      { onSuccess: clearPrivateSession },
    ),
  }),
});

function transientHook(useMutation) {
  return function useTransientMutation(...options) {
    const [trigger, state, lastPromiseInfo] = useMutation(...options);
    const safeTrigger = useCallback(
      (input) => {
        const key = keepTransientAuthData(input ?? {});
        const request = trigger(key);
        const unwrapRequest = request.unwrap.bind(request);
        return Object.assign(request, {
          unwrap: async () => {
            const response = await unwrapRequest();
            return takeTransientAuthData(response.transientKey);
          },
        });
      },
      [trigger],
    );
    return [safeTrigger, state, lastPromiseInfo];
  };
}

export const useRegisterCustomerMutation = transientHook(authApi.useRegisterCustomerMutation);
export const useResendRegistrationCodeMutation = transientHook(
  authApi.useResendRegistrationCodeMutation,
);
export const useVerifyRegistrationCodeMutation = transientHook(
  authApi.useVerifyRegistrationCodeMutation,
);
export const useLoginCustomerMutation = transientHook(authApi.useLoginCustomerMutation);
export const useForgotCustomerPasswordMutation = transientHook(
  authApi.useForgotCustomerPasswordMutation,
);
export const useResendPasswordRecoveryCodeMutation = transientHook(
  authApi.useResendPasswordRecoveryCodeMutation,
);
export const useVerifyPasswordRecoveryCodeMutation = transientHook(
  authApi.useVerifyPasswordRecoveryCodeMutation,
);
export const useResetCustomerPasswordMutation = transientHook(
  authApi.useResetCustomerPasswordMutation,
);
export const useLogoutEverywhereMutation = transientHook(authApi.useLogoutEverywhereMutation);
export const useUpdateCustomerProfileMutation = transientHook(
  authApi.useUpdateCustomerProfileMutation,
);
export const useChangeCustomerPasswordMutation = transientHook(
  authApi.useChangeCustomerPasswordMutation,
);
export const useSetCustomerPasswordMutation = transientHook(authApi.useSetCustomerPasswordMutation);
export const useReauthenticateWithPasswordMutation = transientHook(
  authApi.useReauthenticateWithPasswordMutation,
);
export const useStartGoogleChallengeMutation = transientHook(
  authApi.useStartGoogleChallengeMutation,
);
export const useAuthenticateGoogleMutation = transientHook(authApi.useAuthenticateGoogleMutation);
export const useVerifyGoogleEmailMutation = transientHook(authApi.useVerifyGoogleEmailMutation);
export const useResendGoogleEmailMutation = transientHook(authApi.useResendGoogleEmailMutation);
export const useStartGoogleReauthenticationMutation = transientHook(
  authApi.useStartGoogleReauthenticationMutation,
);
export const useVerifyGoogleReauthenticationMutation = transientHook(
  authApi.useVerifyGoogleReauthenticationMutation,
);
export const useStartGoogleLinkChallengeMutation = transientHook(
  authApi.useStartGoogleLinkChallengeMutation,
);
export const useLinkGoogleAccountMutation = transientHook(authApi.useLinkGoogleAccountMutation);
export const useUnlinkGoogleAccountMutation = transientHook(authApi.useUnlinkGoogleAccountMutation);
