import { Router } from 'express';
import { AppError } from '../../utils/AppError.js';
import { createAuthController } from '../../controllers/auth/auth.controller.js';
import {
  createAdminAuthController,
  createProfileController,
} from '../../controllers/auth/auth.controller.js';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createAuthService } from '../../modules/auth/auth.service.js';
import {
  adminForgotPasswordSchema,
  adminLoginSchema,
  adminLogoutSchema,
  adminPasswordChangeSchema,
  adminPasswordResetResendSchema,
  adminPasswordResetSchema,
  adminPasswordResetVerificationSchema,
  adminRegistrationResendSchema,
  adminRegistrationSchema,
  adminRegistrationVerificationSchema,
} from '../../validations/auth/adminAuth.validation.js';
import {
  customerProfilePatchSchema,
  adminProfilePatchSchema,
} from '../../validations/auth/profile.validation.js';
import { loginSchema } from '../../validations/auth/login.validation.js';
import {
  forgotPasswordSchema,
  passwordChangeSchema,
  passwordRecoveryResendSchema,
  passwordResetChallengeSchema,
  passwordResetSchema,
  passwordSetSchema,
} from '../../validations/auth/password.validation.js';
import { passwordReauthenticationSchema } from '../../validations/auth/reauthentication.validation.js';
import {
  googleAuthenticationSchema,
  googleEmailResendSchema,
  googleEmailVerificationSchema,
  googleLinkSchema,
  googleReauthenticationChallengeSchema,
  googleReauthenticationVerificationSchema,
} from '../../validations/auth/google.validation.js';
import {
  registrationSchema,
  registrationResendSchema,
  registrationVerificationSchema,
} from '../../validations/auth/registration.validation.js';
import {
  csrfBootstrapQuerySchema,
  logoutAllSchema,
  logoutSchema,
  refreshSchema,
} from '../../validations/auth/session.validation.js';

function validate(schema, location = 'body') {
  return (request, _response, next) => {
    const parsed = schema.safeParse(location === 'query' ? request.query : (request.body ?? {}));
    if (!parsed.success) {
      const fields = [
        ...new Set(
          parsed.error.issues
            .map((issue) => issue.path[0])
            .filter((field) => typeof field === 'string'),
        ),
      ];
      next(
        new AppError(
          `Invalid authentication request${fields.length ? `: ${fields.join(', ')}` : ''}.`,
          400,
          'VALIDATION_ERROR',
        ),
      );
      return;
    }
    if (location === 'query') request.validatedQuery = parsed.data;
    else request.validatedBody = parsed.data;
    next();
  };
}

export function createAuthRoutes({ configuration, service }) {
  const authService = service ?? createAuthService({ configuration });
  const router = Router();
  const middleware = createAuthMiddleware(configuration);
  const controller = createAuthController({ configuration, service: authService });

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store, private');
    response.set('Pragma', 'no-cache');
    next();
  });
  router.use(middleware.unambiguousCookies);

  router.get(
    '/csrf',
    middleware.origin,
    validate(csrfBootstrapQuerySchema, 'query'),
    controller.csrf,
  );
  router.post(
    '/register',
    ...middleware.csrf('preauth'),
    validate(registrationSchema),
    controller.register,
  );
  router.post(
    '/register/resend',
    ...middleware.csrf('preauth'),
    validate(registrationResendSchema),
    controller.resend,
  );
  router.post(
    '/register/verify',
    ...middleware.csrf('preauth'),
    validate(registrationVerificationSchema),
    controller.verifyRegistration,
  );
  router.post('/login', ...middleware.csrf('preauth'), validate(loginSchema), controller.login);
  router.post(
    '/password/forgot',
    ...middleware.csrf('preauth'),
    validate(forgotPasswordSchema),
    controller.forgotPassword,
  );
  router.post(
    '/password/reset/resend',
    ...middleware.csrf('preauth'),
    validate(passwordRecoveryResendSchema),
    controller.resendPasswordReset,
  );
  router.post(
    '/password/reset/verify',
    ...middleware.csrf('preauth'),
    validate(passwordResetChallengeSchema),
    controller.verifyPasswordReset,
  );
  router.post(
    '/password/reset',
    ...middleware.csrf('preauth'),
    validate(passwordResetSchema),
    controller.resetPassword,
  );
  router.post(
    '/google/link/reauth/password',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(passwordReauthenticationSchema),
    controller.reauthenticatePassword,
  );
  router.put(
    '/password',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(passwordChangeSchema),
    controller.changePassword,
  );
  router.put(
    '/password/set',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(passwordSetSchema),
    controller.setPassword,
  );
  router.post(
    '/google/challenge',
    ...middleware.csrf('preauth'),
    validate(logoutSchema),
    controller.googleChallenge,
  );
  router.post(
    '/google',
    ...middleware.csrf('preauth'),
    validate(googleAuthenticationSchema),
    controller.googleAuthenticate,
  );
  router.post(
    '/google/email/verify',
    ...middleware.csrf('preauth'),
    validate(googleEmailVerificationSchema),
    controller.verifyGoogleEmail,
  );
  router.post(
    '/google/email/resend',
    ...middleware.csrf('preauth'),
    validate(googleEmailResendSchema),
    controller.resendGoogleEmail,
  );
  router.post(
    '/google/reauth/challenge',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(googleReauthenticationChallengeSchema),
    controller.googleReauthenticationChallenge,
  );
  router.post(
    '/google/reauth/verify',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(googleReauthenticationVerificationSchema),
    controller.googleReauthenticationVerify,
  );
  router.post(
    '/google/link/challenge',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(logoutSchema),
    controller.googleLinkChallenge,
  );
  router.post(
    '/google/link',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(googleLinkSchema),
    controller.googleLink,
  );
  router.delete(
    '/google/link',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(logoutSchema),
    controller.googleUnlink,
  );
  router.post(
    '/refresh',
    ...middleware.csrf('session'),
    validate(refreshSchema),
    controller.refresh,
  );
  router.post(
    '/logout',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(logoutSchema),
    controller.logout,
  );
  router.post(
    '/logout-all',
    middleware.customer,
    ...middleware.csrf('session'),
    validate(logoutAllSchema),
    controller.logoutAll,
  );

  return router;
}

export function createAdminAuthRoutes({ configuration, service }) {
  const authService = service ?? createAuthService({ configuration });
  const router = Router();
  const middleware = createAuthMiddleware(configuration, 'admin');
  const controller = createAdminAuthController({ configuration, service: authService });
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store, private');
    response.set('Pragma', 'no-cache');
    next();
  });
  router.use(middleware.unambiguousCookies);
  router.get(
    '/csrf',
    middleware.origin,
    validate(csrfBootstrapQuerySchema, 'query'),
    controller.csrf,
  );
  router.post(
    '/register',
    ...middleware.csrf('preauth'),
    validate(adminRegistrationSchema),
    controller.register,
  );
  router.post(
    '/register/verify',
    ...middleware.csrf('preauth'),
    validate(adminRegistrationVerificationSchema),
    controller.verifyRegistration,
  );
  router.post(
    '/register/resend',
    ...middleware.csrf('preauth'),
    validate(adminRegistrationResendSchema),
    controller.resendRegistration,
  );
  router.post(
    '/login',
    ...middleware.csrf('preauth'),
    validate(adminLoginSchema),
    controller.login,
  );
  router.post(
    '/refresh',
    ...middleware.csrf('session'),
    validate(refreshSchema),
    controller.refresh,
  );
  router.post(
    '/logout',
    middleware.admin,
    ...middleware.csrf('session'),
    validate(adminLogoutSchema),
    controller.logout,
  );
  router.post(
    '/logout-all',
    middleware.admin,
    ...middleware.csrf('session'),
    validate(adminLogoutSchema),
    controller.logoutAll,
  );
  router.post(
    '/password/forgot',
    ...middleware.csrf('preauth'),
    validate(adminForgotPasswordSchema),
    controller.forgotPassword,
  );
  router.post(
    '/password/reset/resend',
    ...middleware.csrf('preauth'),
    validate(adminPasswordResetResendSchema),
    controller.resendPassword,
  );
  router.post(
    '/password/reset/verify',
    ...middleware.csrf('preauth'),
    validate(adminPasswordResetVerificationSchema),
    controller.verifyPassword,
  );
  router.post(
    '/password/reset',
    ...middleware.csrf('preauth'),
    validate(adminPasswordResetSchema),
    controller.resetPassword,
  );
  router.put(
    '/password',
    middleware.admin,
    ...middleware.csrf('session'),
    validate(adminPasswordChangeSchema),
    controller.changePassword,
  );
  return router;
}

export function createProfileRoutes({ configuration, service }) {
  const authService = service ?? createAuthService({ configuration });
  const router = Router();
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store, private');
    response.set('Pragma', 'no-cache');
    next();
  });
  const customer = createAuthMiddleware(configuration, 'customer');
  const admin = createAuthMiddleware(configuration, 'admin');
  const controller = createProfileController({ service: authService });
  router.get('/users/me', customer.customer, controller.customerGet);
  router.patch(
    '/users/me',
    customer.customer,
    ...customer.csrf('session'),
    validate(customerProfilePatchSchema),
    controller.customerPatch,
  );
  router.get('/admin/users/me', admin.admin, controller.adminGet);
  router.patch(
    '/admin/users/me',
    admin.admin,
    ...admin.csrf('session'),
    validate(adminProfilePatchSchema),
    controller.adminPatch,
  );
  return router;
}
