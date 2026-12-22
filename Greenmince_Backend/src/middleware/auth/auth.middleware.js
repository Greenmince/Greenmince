import {
  createProtectedDigest,
  digestOpaqueToken,
  compareProtectedDigests,
} from '../../utils/auth/crypto.js';
import {
  AUTH_COOKIE,
  assertUnambiguousCustomerCookies,
  createPreauthCsrfToken,
  createSessionCsrfToken,
  requireSingleCookie,
  verifyAccessToken,
} from '../../utils/auth/authTokens.js';
import AuthChallenge from '../../models/auth/AuthChallenge.js';
import AuthRefreshToken from '../../models/auth/AuthRefreshToken.js';
import AuthSession from '../../models/auth/AuthSession.js';
import User from '../../models/User.js';
import { AppError } from '../../utils/AppError.js';

const unauthorized = () => new AppError('Authentication required.', 401, 'AUTHENTICATION_FAILED');
const invalidPreauthContext = () =>
  new AppError('The preauthentication context is invalid or expired.', 401, 'AUTH_CONTEXT_INVALID');
const csrfError = () => new AppError('CSRF validation failed.', 403, 'CSRF_INVALID');

function findTrustedOrigin(request, configuration) {
  const origin = request.get('Origin');
  return typeof origin === 'string' && configuration.CORS_ORIGINS.includes(origin);
}

export function requireTrustedOrigin(configuration) {
  return (request, _response, next) => {
    if (!findTrustedOrigin(request, configuration)) return next(csrfError());
    next();
  };
}

async function getPreauthContext(request, configuration, context = 'customer', now = new Date()) {
  const preauthCookie =
    context === 'admin' ? AUTH_COOKIE.adminPreauth : AUTH_COOKIE.customerPreauth;
  const value = requireSingleCookie(request, preauthCookie.name);
  if (typeof value !== 'string') throw invalidPreauthContext();
  const parts = value.split('.');
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(parts[0]) ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(parts[1])
  ) {
    throw invalidPreauthContext();
  }
  const challenge = await AuthChallenge.findOne({
    challengeId: parts[0],
    purpose: 'pre_auth_context',
    context,
    state: 'active',
    expiresAt: { $gt: now },
  }).select('+secretDigest');
  if (!challenge) throw invalidPreauthContext();
  const expected = createProtectedDigest({
    secret: configuration.auth.csrfSecret,
    purpose: `preauth-cookie-v1:${context}`,
    fields: [context, parts[0], parts[1]],
  });
  if (!compareProtectedDigests(challenge.secretDigest, expected)) throw invalidPreauthContext();
  return {
    id: parts[0],
    cookieValue: value,
    challenge,
    digest: expected,
    csrfToken: createPreauthCsrfToken(parts[0], configuration.auth, context),
  };
}

async function validateSession(sessionId, configuration, context = 'customer', now = new Date()) {
  const role = context === 'admin' ? 'admin' : 'customer';
  const session = await AuthSession.findOne({ sessionId, context });
  if (
    !session ||
    session.state !== 'active' ||
    session.absoluteExpiresAt.getTime() <= now.getTime()
  ) {
    throw new AppError('Session is expired or revoked.', 401, 'SESSION_EXPIRED');
  }
  const user = await User.findById(session.userId).select(
    '+authMethods.password.hash +authMethods.google.subject',
  );
  if (
    !user ||
    user.role !== role ||
    user.status !== 'active' ||
    user.credentialVersion !== session.credentialVersion
  ) {
    throw new AppError('Session is no longer valid.', 401, 'CREDENTIAL_VERSION_MISMATCH');
  }
  return { session, user };
}

export async function resolveCustomerSessionFromCookies(
  request,
  configuration,
  { allowRefresh = true, now = new Date() } = {},
) {
  const access = requireSingleCookie(request, AUTH_COOKIE.customerAccess.name);
  if (access) {
    try {
      const claims = verifyAccessToken(access, configuration.auth, 'customer', now);
      const current = await validateSession(claims.sid, configuration, 'customer', now);
      if (
        String(current.user._id) !== claims.sub ||
        claims.cv !== current.user.credentialVersion ||
        claims.exp * 1000 > current.session.absoluteExpiresAt.getTime()
      ) {
        throw new AppError('Session is no longer valid.', 401, 'CREDENTIAL_VERSION_MISMATCH');
      }
      return { ...current, claims, source: 'access' };
    } catch (error) {
      if (error?.name !== 'TokenExpiredError' && error instanceof AppError) throw error;
      if (error?.name !== 'TokenExpiredError' && !allowRefresh) throw unauthorized();
    }
  }
  if (!allowRefresh) throw unauthorized();
  const rawRefresh = requireSingleCookie(request, AUTH_COOKIE.customerRefresh.name);
  if (typeof rawRefresh !== 'string') throw unauthorized();
  let digest;
  try {
    digest = digestOpaqueToken(rawRefresh, configuration.auth.refreshTokenHmacKey);
  } catch {
    throw unauthorized();
  }
  const refresh = await AuthRefreshToken.findOne({
    tokenDigest: digest,
    state: 'current',
    expiresAt: { $gt: now },
  }).select('+tokenDigest');
  if (!refresh) throw unauthorized();
  const current = await validateSession(refresh.sessionId, configuration, 'customer', now);
  if (String(current.user._id) !== String(refresh.userId)) throw unauthorized();
  return { ...current, refresh, rawToken: rawRefresh, source: 'refresh' };
}

export async function resolveAdminSessionFromCookies(
  request,
  configuration,
  { allowRefresh = true, now = new Date() } = {},
) {
  const access = requireSingleCookie(request, AUTH_COOKIE.adminAccess.name);
  if (access) {
    try {
      const claims = verifyAccessToken(access, configuration.auth, 'admin', now);
      const current = await validateSession(claims.sid, configuration, 'admin', now);
      if (
        String(current.user._id) !== claims.sub ||
        claims.cv !== current.user.credentialVersion ||
        claims.exp * 1000 > current.session.absoluteExpiresAt.getTime()
      ) {
        throw new AppError('Session is no longer valid.', 401, 'CREDENTIAL_VERSION_MISMATCH');
      }
      return { ...current, claims, source: 'access' };
    } catch (error) {
      if (error?.name !== 'TokenExpiredError' && error instanceof AppError) throw error;
      if (error?.name !== 'TokenExpiredError' && !allowRefresh) throw unauthorized();
    }
  }
  if (!allowRefresh) throw unauthorized();
  const rawRefresh = requireSingleCookie(request, AUTH_COOKIE.adminRefresh.name);
  if (typeof rawRefresh !== 'string') throw unauthorized();
  let digest;
  try {
    digest = digestOpaqueToken(rawRefresh, configuration.auth.refreshTokenHmacKey);
  } catch {
    throw unauthorized();
  }
  const refresh = await AuthRefreshToken.findOne({
    tokenDigest: digest,
    state: 'current',
    expiresAt: { $gt: now },
  }).select('+tokenDigest');
  if (!refresh) throw unauthorized();
  const current = await validateSession(refresh.sessionId, configuration, 'admin', now);
  if (String(current.user._id) !== String(refresh.userId)) throw unauthorized();
  return { ...current, refresh, rawToken: rawRefresh, source: 'refresh' };
}

export function createAuthMiddleware(configuration, context = 'customer') {
  const origin = requireTrustedOrigin(configuration);
  const accessCookie = context === 'admin' ? AUTH_COOKIE.adminAccess : AUTH_COOKIE.customerAccess;
  const sessionResolver =
    context === 'admin' ? resolveAdminSessionFromCookies : resolveCustomerSessionFromCookies;

  async function preauth(request, _response, next) {
    try {
      request.authPreauth = await getPreauthContext(request, configuration, context);
      next();
    } catch (error) {
      next(error instanceof AppError ? error : unauthorized());
    }
  }

  async function customer(request, _response, next) {
    try {
      const access = requireSingleCookie(request, accessCookie.name);
      if (!access) throw unauthorized();
      const claims = verifyAccessToken(access, configuration.auth, context);
      const current = await validateSession(claims.sid, configuration, context);
      if (
        String(current.user._id) !== claims.sub ||
        claims.cv !== current.user.credentialVersion ||
        claims.exp * 1000 > current.session.absoluteExpiresAt.getTime()
      ) {
        throw new AppError('Session is no longer valid.', 401, 'CREDENTIAL_VERSION_MISMATCH');
      }
      request.auth = { context, ...current, claims };
      next();
    } catch (error) {
      if (error?.name === 'TokenExpiredError') {
        next(new AppError('Access token expired.', 401, 'ACCESS_TOKEN_EXPIRED'));
        return;
      }
      if (error instanceof AppError) next(error);
      else next(unauthorized());
    }
  }

  function csrf(mode) {
    return [
      origin,
      async (request, _response, next) => {
        try {
          let expected;
          if (mode === 'preauth') {
            request.authPreauth = await getPreauthContext(request, configuration, context);
            expected = request.authPreauth.csrfToken;
          } else {
            request.authSessionContext = await sessionResolver(request, configuration);
            expected = createSessionCsrfToken(
              request.authSessionContext.session,
              configuration.auth,
            );
          }
          const supplied = request.get('X-CSRF-Token');
          if (!compareProtectedDigests(expected, supplied)) throw csrfError();
          next();
        } catch (error) {
          next(error instanceof AppError ? error : csrfError());
        }
      },
    ];
  }

  function unambiguousCookies(request, _response, next) {
    try {
      assertUnambiguousCustomerCookies(request);
      next();
    } catch (error) {
      next(error);
    }
  }

  const authMiddleware = { origin, preauth, csrf, unambiguousCookies, authenticate: customer };
  authMiddleware[context] = customer;
  return authMiddleware;
}
