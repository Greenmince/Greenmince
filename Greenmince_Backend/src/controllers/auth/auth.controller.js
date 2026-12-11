import { sendSuccess } from '../../utils/successResponse.js';
import {
  AUTH_COOKIE,
  clearCustomerCookies,
  clearContextCookies,
  clearContextPreauthCookie,
  clearPreauthCookie,
  clearScopedAuthCookie,
  requireSingleCookie,
  setScopedAuthCookie,
  setCustomerCookies,
  setAdminCookies,
  setContextPreauthCookie,
  setPreauthCookie,
} from '../../utils/auth/authTokens.js';
import {
  resolveAdminSessionFromCookies,
  resolveCustomerSessionFromCookies,
} from '../../middleware/auth/auth.middleware.js';

function noStore(response) {
  response.set('Cache-Control', 'no-store, private');
  response.set('Pragma', 'no-cache');
}

export function createAuthController({ configuration, service }) {
  return {
    csrf: async (request, response) => {
      noStore(response);
      if (request.validatedQuery.context === 'preauth') {
        const context = await service.getOrCreatePreauth(
          requireSingleCookie(request, 'gm_customer_preauth'),
          request,
          response,
        );
        setPreauthCookie(response, {
          cookieValue: context.value,
          expiresAt: context.expiresAt,
          configuration: configuration.auth,
        });
        return sendSuccess(response, {
          message: 'CSRF context initialized',
          data: {
            csrfToken: service.createPreauthCsrfToken(context.id),
            expiresAt: context.expiresAt,
          },
        });
      }
      const context = await resolveCustomerSessionFromCookies(request, configuration, {
        allowRefresh: true,
      });
      return sendSuccess(response, {
        message: 'CSRF context initialized',
        data: {
          csrfToken: service.createSessionCsrfToken(context.session),
          expiresAt: context.session.absoluteExpiresAt,
        },
      });
    },
    register: async (request, response) => {
      noStore(response);
      const result = await service.register({
        input: request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'If the address can be verified, a code has been sent.',
        data: result,
      });
    },
    resend: async (request, response) => {
      noStore(response);
      const result = await service.resendRegistration({
        challengeId: request.validatedBody.challengeId,
        preauth: request.authPreauth,
        request,
        response,
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'A new verification code has been issued.',
        data: result,
      });
    },
    verifyRegistration: async (request, response) => {
      noStore(response);
      const result = await service.verifyRegistration({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      setCustomerCookies(response, { ...result, configuration: configuration.auth });
      clearPreauthCookie(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Email verified and customer signed in',
        data: { user: service.publicUser(result.user), csrfToken: result.csrfToken },
      });
    },
    login: async (request, response) => {
      noStore(response);
      const result = await service.login({ input: request.validatedBody, request, response });
      setCustomerCookies(response, { ...result, configuration: configuration.auth });
      clearPreauthCookie(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Signed in successfully',
        data: { user: result.user, csrfToken: result.csrfToken },
      });
    },
    refresh: async (request, response) => {
      noStore(response);
      try {
        const result = await service.refresh({
          rawToken: requireSingleCookie(request, AUTH_COOKIE.customerRefresh.name),
        });
        setCustomerCookies(response, { ...result, configuration: configuration.auth });
        return sendSuccess(response, {
          message: 'Session refreshed',
          data: { refreshed: true, csrfToken: result.csrfToken },
        });
      } catch (error) {
        if (error.statusCode === 401) clearCustomerCookies(response, configuration.auth);
        throw error;
      }
    },
    logout: async (request, response) => {
      noStore(response);
      await service.logoutCurrent({ authContext: request.auth, request });
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, { message: 'Signed out', data: { loggedOut: true } });
    },
    logoutAll: async (request, response) => {
      noStore(response);
      await service.logoutAll({ authContext: request.auth, request });
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Signed out everywhere',
        data: { loggedOutEverywhere: true },
      });
    },
    forgotPassword: async (request, response) => {
      noStore(response);
      const result = await service.forgotPassword({
        email: request.validatedBody.email,
        preauth: request.authPreauth,
        request,
        response,
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'If the address is eligible, a recovery code has been sent.',
        data: result,
      });
    },
    resendPasswordReset: async (request, response) => {
      noStore(response);
      const result = await service.resendPasswordReset({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'If the recovery request is eligible, a new code has been issued.',
        data: result,
      });
    },
    verifyPasswordReset: async (request, response) => {
      noStore(response);
      const result = await service.verifyPasswordResetOtp({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      if (result.authorized) {
        setScopedAuthCookie(
          response,
          AUTH_COOKIE.customerReset,
          result.token,
          result.expiresAt,
          configuration.auth,
        );
      }
      return sendSuccess(response, {
        message: 'Recovery verification processed',
        data: { resetAuthorized: result.authorized, expiresAt: result.expiresAt },
      });
    },
    resetPassword: async (request, response) => {
      noStore(response);
      const result = await service.updateCustomerPassword({
        preauth: request.authPreauth,
        resetCookie: requireSingleCookie(request, AUTH_COOKIE.customerReset.name),
        newPassword: request.validatedBody.newPassword,
        operation: 'password_reset',
        request,
        response,
      });
      clearScopedAuthCookie(response, AUTH_COOKIE.customerReset, configuration.auth);
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Password reset successfully',
        data: { passwordReset: result.changed },
      });
    },
    reauthenticatePassword: async (request, response) => {
      noStore(response);
      const result = await service.reauthenticatePassword({
        authContext: request.auth,
        ...request.validatedBody,
        request,
        response,
      });
      setScopedAuthCookie(
        response,
        AUTH_COOKIE.customerReauth,
        result.token,
        result.expiresAt,
        configuration.auth,
      );
      return sendSuccess(response, {
        message: 'Recent authentication verified',
        data: { reauthenticated: true, expiresAt: result.expiresAt },
      });
    },
    changePassword: async (request, response) => {
      noStore(response);
      request.authReauthCookie = requireSingleCookie(request, AUTH_COOKIE.customerReauth.name);
      const result = await service.updateCustomerPassword({
        authContext: request.auth,
        newPassword: request.validatedBody.newPassword,
        operation: 'change_password',
        request,
        response,
      });
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Password changed successfully',
        data: { passwordChanged: result.changed },
      });
    },
    setPassword: async (request, response) => {
      noStore(response);
      request.authReauthCookie = requireSingleCookie(request, AUTH_COOKIE.customerReauth.name);
      const result = await service.updateCustomerPassword({
        authContext: request.auth,
        newPassword: request.validatedBody.newPassword,
        operation: 'set_password',
        request,
        response,
      });
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Password established successfully',
        data: { passwordSet: result.changed },
      });
    },
    googleChallenge: async (request, response) => {
      noStore(response);
      const result = await service.createGoogleChallenge({
        preauth: request.authPreauth,
        request,
        response,
      });
      return sendSuccess(response, {
        message: 'Google authentication challenge created',
        data: result,
      });
    },
    googleAuthenticate: async (request, response) => {
      noStore(response);
      const result = await service.googleAuthenticate({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      if (result.verificationRequired) {
        return sendSuccess(response, {
          statusCode: 202,
          message: 'Additional email verification is required',
          data: result,
        });
      }
      setCustomerCookies(response, { ...result, configuration: configuration.auth });
      clearPreauthCookie(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Signed in successfully',
        data: { user: result.user, csrfToken: result.csrfToken },
      });
    },
    resendGoogleEmail: async (request, response) => {
      noStore(response);
      const result = await service.resendGoogleEmail({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'A new verification code has been issued',
        data: result,
      });
    },
    verifyGoogleEmail: async (request, response) => {
      noStore(response);
      const result = await service.verifyGoogleEmail({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
      });
      setCustomerCookies(response, { ...result, configuration: configuration.auth });
      clearPreauthCookie(response, configuration.auth);
      return sendSuccess(response, {
        message: 'Email verified and customer signed in',
        data: { user: result.user, csrfToken: result.csrfToken },
      });
    },
    googleReauthenticationChallenge: async (request, response) => {
      noStore(response);
      const result = await service.createGoogleChallenge({
        authContext: request.auth,
        purpose: request.validatedBody.operation,
        request,
        response,
      });
      return sendSuccess(response, {
        message: 'Google reauthentication challenge created',
        data: result,
      });
    },
    googleReauthenticationVerify: async (request, response) => {
      noStore(response);
      const result = await service.verifyGoogleReauthentication({
        ...request.validatedBody,
        authContext: request.auth,
        request,
        response,
      });
      setScopedAuthCookie(
        response,
        AUTH_COOKIE.customerReauth,
        result.token,
        result.expiresAt,
        configuration.auth,
      );
      return sendSuccess(response, {
        message: 'Recent authentication verified',
        data: { reauthenticated: true, expiresAt: result.expiresAt },
      });
    },
    googleLinkChallenge: async (request, response) => {
      noStore(response);
      const reauthCookie = requireSingleCookie(request, AUTH_COOKIE.customerReauth.name);
      const result = await service.createGoogleChallenge({
        authContext: request.auth,
        purpose: 'link_google',
        reauthCookie,
        request,
        response,
      });
      return sendSuccess(response, { message: 'Google linking challenge created', data: result });
    },
    googleLink: async (request, response) => {
      noStore(response);
      request.authReauthCookie = requireSingleCookie(request, AUTH_COOKIE.customerReauth.name);
      const result = await service.googleLink({
        ...request.validatedBody,
        authContext: request.auth,
        reauthCookie: request.authReauthCookie,
        request,
        response,
      });
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, { message: 'Google account linked', data: result });
    },
    googleUnlink: async (request, response) => {
      noStore(response);
      const result = await service.googleUnlink({
        authContext: request.auth,
        reauthCookie: requireSingleCookie(request, AUTH_COOKIE.customerReauth.name),
        request,
        response,
      });
      clearCustomerCookies(response, configuration.auth);
      return sendSuccess(response, { message: 'Google account unlinked', data: result });
    },
  };
}

export function createAdminAuthController({ configuration, service }) {
  const authConfig = configuration.auth;
  return {
    csrf: async (request, response) => {
      noStore(response);
      if (request.validatedQuery.context === 'preauth') {
        const context = await service.getOrCreatePreauth(
          requireSingleCookie(request, AUTH_COOKIE.adminPreauth.name),
          request,
          response,
          'admin',
        );
        setContextPreauthCookie(response, {
          cookieValue: context.value,
          expiresAt: context.expiresAt,
          configuration: authConfig,
          context: 'admin',
        });
        return sendSuccess(response, {
          message: 'CSRF context initialized',
          data: {
            csrfToken: service.createPreauthCsrfToken(context.id, 'admin'),
            expiresAt: context.expiresAt,
          },
        });
      }
      const context = await resolveAdminSessionFromCookies(request, configuration, {
        allowRefresh: true,
      });
      return sendSuccess(response, {
        message: 'CSRF context initialized',
        data: {
          csrfToken: service.createSessionCsrfToken(context.session),
          expiresAt: context.session.absoluteExpiresAt,
        },
      });
    },
    register: async (request, response) => {
      noStore(response);
      const result = await service.register({
        input: request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
        context: 'admin',
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'Administrator verification code sent.',
        data: result,
      });
    },
    resendRegistration: async (request, response) => {
      noStore(response);
      const result = await service.resendRegistration({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
        context: 'admin',
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'A new verification code has been issued.',
        data: result,
      });
    },
    verifyRegistration: async (request, response) => {
      noStore(response);
      const result = await service.verifyRegistration({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
        context: 'admin',
      });
      setAdminCookies(response, { ...result, configuration: authConfig });
      clearContextPreauthCookie(response, authConfig, 'admin');
      return sendSuccess(response, {
        message: 'Administrator email verified and signed in.',
        data: { user: service.publicUser(result.user), csrfToken: result.csrfToken },
      });
    },
    login: async (request, response) => {
      noStore(response);
      const result = await service.login({
        input: request.validatedBody,
        request,
        response,
        context: 'admin',
      });
      setAdminCookies(response, { ...result, configuration: authConfig });
      return sendSuccess(response, {
        message: 'Signed in successfully',
        data: { user: result.user, csrfToken: result.csrfToken },
      });
    },
    refresh: async (request, response) => {
      noStore(response);
      try {
        const result = await service.refresh({
          rawToken: requireSingleCookie(request, AUTH_COOKIE.adminRefresh.name),
          context: 'admin',
        });
        setAdminCookies(response, { ...result, configuration: authConfig });
        return sendSuccess(response, {
          message: 'Session refreshed',
          data: { refreshed: true, csrfToken: result.csrfToken },
        });
      } catch (error) {
        if (error.statusCode === 401) clearContextCookies(response, authConfig, 'admin');
        throw error;
      }
    },
    logout: async (request, response) => {
      noStore(response);
      await service.logoutCurrent({ authContext: request.auth, request });
      clearContextCookies(response, authConfig, 'admin');
      return sendSuccess(response, { message: 'Signed out', data: { loggedOut: true } });
    },
    logoutAll: async (request, response) => {
      noStore(response);
      await service.logoutAll({ authContext: request.auth, request });
      clearContextCookies(response, authConfig, 'admin');
      return sendSuccess(response, {
        message: 'Signed out everywhere',
        data: { loggedOutEverywhere: true },
      });
    },
    forgotPassword: async (request, response) => {
      noStore(response);
      const result = await service.forgotPassword({
        email: request.validatedBody.email,
        preauth: request.authPreauth,
        request,
        response,
        context: 'admin',
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'If the address is eligible, a recovery code has been sent.',
        data: result,
      });
    },
    resendPassword: async (request, response) => {
      noStore(response);
      const result = await service.resendPasswordReset({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
        context: 'admin',
      });
      return sendSuccess(response, {
        statusCode: 202,
        message: 'If the recovery request is eligible, a new code has been issued.',
        data: result,
      });
    },
    verifyPassword: async (request, response) => {
      noStore(response);
      const result = await service.verifyPasswordResetOtp({
        ...request.validatedBody,
        preauth: request.authPreauth,
        request,
        response,
        context: 'admin',
      });
      if (result.authorized)
        setScopedAuthCookie(
          response,
          AUTH_COOKIE.adminReset,
          result.token,
          result.expiresAt,
          authConfig,
        );
      return sendSuccess(response, {
        message: 'Recovery verification processed',
        data: { resetAuthorized: result.authorized, expiresAt: result.expiresAt },
      });
    },
    resetPassword: async (request, response) => {
      noStore(response);
      const result = await service.updateCustomerPassword({
        context: 'admin',
        preauth: request.authPreauth,
        resetCookie: requireSingleCookie(request, AUTH_COOKIE.adminReset.name),
        newPassword: request.validatedBody.newPassword,
        operation: 'password_reset',
        request,
        response,
      });
      clearScopedAuthCookie(response, AUTH_COOKIE.adminReset, authConfig);
      clearContextCookies(response, authConfig, 'admin');
      return sendSuccess(response, {
        message: 'Password reset successfully',
        data: { passwordReset: result.changed },
      });
    },
    changePassword: async (request, response) => {
      noStore(response);
      const result = await service.updateCustomerPassword({
        authContext: request.auth,
        context: 'admin',
        currentPassword: request.validatedBody.currentPassword,
        newPassword: request.validatedBody.newPassword,
        operation: 'admin_password_change',
        request,
        response,
      });
      clearContextCookies(response, authConfig, 'admin');
      return sendSuccess(response, {
        message: 'Password changed successfully',
        data: { passwordChanged: result.changed },
      });
    },
  };
}

export function createProfileController({ service }) {
  return {
    customerGet: async (request, response) =>
      sendSuccess(response, {
        message: 'Profile retrieved',
        data: { user: await service.readProfile(request.auth.user._id, 'customer') },
      }),
    customerPatch: async (request, response) =>
      sendSuccess(response, {
        message: 'Profile updated',
        data: {
          user: await service.updateProfile(
            request.auth.user._id,
            'customer',
            request.validatedBody,
            request,
          ),
        },
      }),
    adminGet: async (request, response) =>
      sendSuccess(response, {
        message: 'Profile retrieved',
        data: { user: await service.readProfile(request.auth.user._id, 'admin') },
      }),
    adminPatch: async (request, response) =>
      sendSuccess(response, {
        message: 'Profile updated',
        data: {
          user: await service.updateProfile(
            request.auth.user._id,
            'admin',
            request.validatedBody,
            request,
          ),
        },
      }),
  };
}
