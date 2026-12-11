import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { AppError } from '../AppError.js';
import { deriveCsrfToken, isValidOpaqueToken } from './crypto.js';

export const AUTH_COOKIE = Object.freeze({
  customerAccess: { name: 'gm_customer_access', path: '/api/v1' },
  customerRefresh: { name: 'gm_customer_refresh', path: '/api/v1/auth' },
  customerPreauth: { name: 'gm_customer_preauth', path: '/api/v1/auth' },
  customerReset: { name: 'gm_customer_reset', path: '/api/v1/auth/password/reset' },
  customerReauth: { name: 'gm_customer_reauth', path: '/api/v1/auth' },
  adminAccess: { name: 'gm_admin_access', path: '/api/v1' },
  adminRefresh: { name: 'gm_admin_refresh', path: '/api/v1/admin/auth' },
  adminPreauth: { name: 'gm_admin_preauth', path: '/api/v1/admin/auth' },
  adminReset: { name: 'gm_admin_reset', path: '/api/v1/admin/auth/password/reset' },
});

const keyIdPattern = /^[A-Za-z0-9_-]{1,32}$/;

export function accessLifetimeSeconds(session, configuration, now = new Date()) {
  const remaining = Math.floor((session.absoluteExpiresAt.getTime() - now.getTime()) / 1000);
  return Math.min(configuration.accessTokenTtlSeconds, remaining);
}

export function signAccessToken({ user, session, configuration, now = new Date() }) {
  const lifetime = accessLifetimeSeconds(session, configuration, now);
  if (!Number.isInteger(lifetime) || lifetime <= 0) throw new Error('Session has expired.');
  const issuedAt = Math.floor(now.getTime() / 1000);
  const expiresAt = Math.min(
    issuedAt + lifetime,
    Math.floor(session.absoluteExpiresAt.getTime() / 1000),
  );
  const audience =
    session.context === 'customer' ? configuration.customerAudience : configuration.adminAudience;

  return jwt.sign(
    {
      sub: String(user._id),
      sid: session.sessionId,
      ctx: session.context,
      cv: user.credentialVersion,
      iat: issuedAt,
      exp: expiresAt,
    },
    configuration.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: configuration.jwtIssuer,
      audience,
      jwtid: cryptoRandomId(),
      keyid: configuration.jwtKeyId,
    },
  );
}

function cryptoRandomId() {
  return randomBytes(24).toString('base64url');
}

export function verifyAccessToken(token, configuration, expectedContext, now = new Date()) {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('Invalid access token.');
  const decoded = jwt.decode(token, { complete: true });
  const header = decoded?.header;
  if (
    !header ||
    header.alg !== 'HS256' ||
    typeof header.kid !== 'string' ||
    !keyIdPattern.test(header.kid)
  ) {
    throw new Error('Invalid access token.');
  }
  const signingKeys = new Map([[configuration.jwtKeyId, configuration.jwtSecret]]);
  if (configuration.previousJwtKeyId && configuration.previousJwtSecret) {
    signingKeys.set(configuration.previousJwtKeyId, configuration.previousJwtSecret);
  }
  const key = signingKeys.get(header.kid);
  if (!key) throw new Error('Invalid access token.');
  const audience =
    expectedContext === 'customer' ? configuration.customerAudience : configuration.adminAudience;
  const payload = jwt.verify(token, key, {
    algorithms: ['HS256'],
    issuer: configuration.jwtIssuer,
    audience,
    clockTimestamp: Math.floor(now.getTime() / 1000),
  });
  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.ctx !== expectedContext ||
    !/^[a-f\d]{24}$/i.test(payload.sub) ||
    !isValidOpaqueToken(payload.sid) ||
    !Number.isSafeInteger(payload.cv) ||
    payload.cv < 0 ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.exp) ||
    payload.exp <= Math.floor(now.getTime() / 1000) ||
    payload.exp <= payload.iat ||
    payload.iat > Math.floor(now.getTime() / 1000) ||
    payload.exp - payload.iat > configuration.accessTokenTtlSeconds ||
    typeof payload.jti !== 'string' ||
    payload.jti.length < 32 ||
    payload.jti.length > 128
  ) {
    throw new Error('Invalid access token.');
  }
  return payload;
}

function cookieOptions(configuration, expiresAt) {
  return {
    httpOnly: true,
    secure: configuration.cookieSecure,
    sameSite: 'lax',
    expires: expiresAt,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
  };
}

export function setContextCookies(
  response,
  { accessToken, refreshToken, session, configuration, context = 'customer' },
) {
  const access = context === 'admin' ? AUTH_COOKIE.adminAccess : AUTH_COOKIE.customerAccess;
  const refresh = context === 'admin' ? AUTH_COOKIE.adminRefresh : AUTH_COOKIE.customerRefresh;
  response.cookie(access.name, accessToken, {
    ...cookieOptions(
      configuration,
      new Date(
        Math.min(
          Date.now() + configuration.accessTokenTtlSeconds * 1000,
          session.absoluteExpiresAt.getTime(),
        ),
      ),
    ),
    path: access.path,
  });
  response.cookie(refresh.name, refreshToken, {
    ...cookieOptions(configuration, session.absoluteExpiresAt),
    path: refresh.path,
  });
}

export const setCustomerCookies = (response, options) =>
  setContextCookies(response, { ...options, context: 'customer' });
export const setAdminCookies = (response, options) =>
  setContextCookies(response, { ...options, context: 'admin' });

export function setPreauthCookie(response, { cookieValue, expiresAt, configuration }) {
  response.cookie(AUTH_COOKIE.customerPreauth.name, cookieValue, {
    ...cookieOptions(configuration, expiresAt),
    path: AUTH_COOKIE.customerPreauth.path,
  });
}

export function clearPreauthCookie(response, configuration) {
  response.clearCookie(AUTH_COOKIE.customerPreauth.name, {
    httpOnly: true,
    secure: configuration.cookieSecure,
    sameSite: 'lax',
    path: AUTH_COOKIE.customerPreauth.path,
  });
}

export function clearContextPreauthCookie(response, configuration, context) {
  const cookie = context === 'admin' ? AUTH_COOKIE.adminPreauth : AUTH_COOKIE.customerPreauth;
  response.clearCookie(cookie.name, {
    httpOnly: true,
    secure: configuration.cookieSecure,
    sameSite: 'lax',
    path: cookie.path,
  });
}

export function clearCustomerCookies(response, configuration) {
  for (const cookie of [
    AUTH_COOKIE.customerAccess,
    AUTH_COOKIE.customerRefresh,
    AUTH_COOKIE.customerPreauth,
    AUTH_COOKIE.customerReset,
    AUTH_COOKIE.customerReauth,
  ]) {
    response.clearCookie(cookie.name, {
      httpOnly: true,
      secure: configuration.cookieSecure,
      sameSite: 'lax',
      path: cookie.path,
    });
  }
}

export function setContextPreauthCookie(
  response,
  { cookieValue, expiresAt, configuration, context },
) {
  const cookie = context === 'admin' ? AUTH_COOKIE.adminPreauth : AUTH_COOKIE.customerPreauth;
  response.cookie(cookie.name, cookieValue, {
    ...cookieOptions(configuration, expiresAt),
    path: cookie.path,
  });
}

export function clearContextCookies(response, configuration, context) {
  const cookies =
    context === 'admin'
      ? [
          AUTH_COOKIE.adminAccess,
          AUTH_COOKIE.adminRefresh,
          AUTH_COOKIE.adminPreauth,
          AUTH_COOKIE.adminReset,
        ]
      : [
          AUTH_COOKIE.customerAccess,
          AUTH_COOKIE.customerRefresh,
          AUTH_COOKIE.customerPreauth,
          AUTH_COOKIE.customerReset,
          AUTH_COOKIE.customerReauth,
        ];
  for (const cookie of cookies) {
    response.clearCookie(cookie.name, {
      httpOnly: true,
      secure: configuration.cookieSecure,
      sameSite: 'lax',
      path: cookie.path,
    });
  }
}

export function setScopedAuthCookie(response, cookie, value, expiresAt, configuration) {
  response.cookie(cookie.name, value, {
    ...cookieOptions(configuration, expiresAt),
    path: cookie.path,
  });
}

export function clearScopedAuthCookie(response, cookie, configuration) {
  response.clearCookie(cookie.name, {
    httpOnly: true,
    secure: configuration.cookieSecure,
    sameSite: 'lax',
    path: cookie.path,
  });
}

export function createSessionCsrfToken(session, configuration) {
  return deriveCsrfToken({
    secret: configuration.csrfSecret,
    context: session.context,
    sessionId: session.sessionId,
    csrfVersion: session.csrfVersion,
  });
}

export function createPreauthCsrfToken(challengeId, configuration, context = 'customer') {
  return deriveCsrfToken({
    secret: configuration.csrfSecret,
    context,
    contextId: challengeId,
  });
}

export function readCookieValues(request, cookieName) {
  const raw = request.headers.cookie;
  if (typeof raw !== 'string') return [];
  const values = [];
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== cookieName) continue;
    try {
      values.push(decodeURIComponent(part.slice(separator + 1).trim()));
    } catch {
      return [null, null];
    }
  }
  return values;
}

export function assertUnambiguousCustomerCookies(request) {
  for (const cookie of Object.values(AUTH_COOKIE)) requireSingleCookie(request, cookie.name);
}

export function requireSingleCookie(request, cookieName) {
  const values = readCookieValues(request, cookieName);
  if (values.length > 1)
    throw new AppError('Authentication context is invalid.', 401, 'AUTH_CONTEXT_INVALID');
  return values[0];
}
