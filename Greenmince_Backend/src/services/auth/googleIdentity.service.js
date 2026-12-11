import { OAuth2Client } from 'google-auth-library';
import { normalizeEmail, isValidName } from '../../utils/auth/identityNormalization.js';

const trustedIssuers = new Set(['accounts.google.com', 'https://accounts.google.com']);

export function createGoogleIdentityVerifier({
  client = new OAuth2Client({ transporterOptions: { timeout: 5000 } }),
  clock = () => Date.now(),
} = {}) {
  return async function verifyGoogleIdentity(idToken, expectedNonce, googleConfiguration) {
    if (
      !googleConfiguration?.enabled ||
      typeof idToken !== 'string' ||
      idToken.length > 8192 ||
      (expectedNonce !== undefined && !/^[A-Za-z0-9_-]{1,256}$/.test(expectedNonce))
    ) {
      throw new Error('Google identity could not be verified.');
    }
    const ticket = await client.verifyIdToken({
      idToken,
      audience: googleConfiguration.clientIds,
    });
    const claims = ticket.getPayload();
    const nowSeconds = Math.floor(clock() / 1000);
    if (
      !claims ||
      !trustedIssuers.has(claims.iss) ||
      !googleConfiguration.clientIds.includes(claims.aud) ||
      (claims.azp && !googleConfiguration.clientIds.includes(claims.azp)) ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= nowSeconds ||
      !Number.isFinite(claims.iat) ||
      claims.iat > nowSeconds + 60 ||
      nowSeconds - claims.iat > 86400 ||
      typeof claims.nonce !== 'string' ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(claims.nonce) ||
      (expectedNonce !== undefined && claims.nonce !== expectedNonce) ||
      typeof claims.sub !== 'string' ||
      claims.sub.length < 1 ||
      claims.sub.length > 255 ||
      typeof claims.email !== 'string' ||
      claims.email.length > 254 ||
      claims.email_verified !== true ||
      typeof claims.name !== 'string' ||
      !isValidName(claims.name)
    ) {
      throw new Error('Google identity could not be verified.');
    }
    const emailNormalized = normalizeEmail(claims.email);
    const domain = emailNormalized.split('@')[1];
    const isGmail = domain === 'gmail.com' || domain === 'googlemail.com';
    const trustedWorkspace =
      typeof claims.hd === 'string' &&
      claims.hd.toLowerCase() === domain &&
      googleConfiguration.trustedWorkspaceDomains.includes(domain);
    return Object.freeze({
      subject: claims.sub,
      nonce: claims.nonce,
      email: claims.email,
      emailNormalized,
      name: claims.name.trim(),
      authoritativeEmail: isGmail || trustedWorkspace,
    });
  };
}

export const verifyGoogleIdentity = createGoogleIdentityVerifier();
