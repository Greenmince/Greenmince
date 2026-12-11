import nodemailer from 'nodemailer';
import { AppError } from '../../utils/AppError.js';

let configuredTransport;
let configuredTransportKey;

export function createSmtpTransport(smtp) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );
}

export async function sendAuthEmail({
  smtp,
  to,
  name = 'Customer',
  otp,
  expiresAt,
  kind,
  transport,
}) {
  const otpKinds = new Map([
    ['registration', 'Verify your Greenmince email'],
    ['admin_registration', 'Verify administrator access to Greenmince'],
    ['password_reset', 'Your Greenmince password recovery code'],
    ['admin_password_reset', 'Your Greenmince administrator recovery code'],
    ['google_email_verification', 'Verify your Greenmince email'],
  ]);
  const notificationKinds = new Map([
    ['password_reset_notice', 'Your Greenmince password was reset'],
    ['password_change_notice', 'Your Greenmince password was changed'],
    ['admin_password_reset_notice', 'Your Greenmince administrator password was reset'],
    ['admin_password_change_notice', 'Your Greenmince administrator password was changed'],
  ]);
  if (
    typeof to !== 'string' ||
    typeof name !== 'string' ||
    (!otpKinds.has(kind) && !notificationKinds.has(kind))
  ) {
    throw new TypeError('Invalid authentication email message.');
  }
  const isOtp = otpKinds.has(kind);
  if (isOtp && (!/^\d{6}$/.test(otp) || !(expiresAt instanceof Date))) {
    throw new TypeError('Invalid authentication OTP message.');
  }
  let mailTransport = transport;
  if (!mailTransport) {
    const key = `${smtp.host}:${smtp.port}:${smtp.user}`;
    if (!configuredTransport || configuredTransportKey !== key) {
      configuredTransport = createSmtpTransport(smtp);
      configuredTransportKey = key;
    }
    mailTransport = configuredTransport;
  }
  const safeName = escapeHtml(name);
  const text = isOtp
    ? `Hello ${name},\n\nYour Greenmince verification code is ${otp}. It expires in five minutes, at ${expiresAt.toISOString()}. If you did not request this code, ignore this email.`
    : `Hello ${name},\n\n${notificationKinds.get(kind)}. If you did not make this change, contact Greenmince support immediately.`;
  const html = isOtp
    ? `<main><h1>Greenmince verification</h1><p>Hello ${safeName},</p><p>Your verification code is <strong>${otp}</strong>.</p><p>This code expires in five minutes, at ${escapeHtml(expiresAt.toISOString())}.</p><p>If you did not request this code, ignore this email.</p></main>`
    : `<main><h1>${escapeHtml(notificationKinds.get(kind))}</h1><p>Hello ${safeName},</p><p>If you did not make this change, contact Greenmince support immediately.</p></main>`;
  try {
    await mailTransport.sendMail({
      from: smtp.from,
      to,
      subject: otpKinds.get(kind) ?? notificationKinds.get(kind),
      text,
      html,
      headers: { 'X-Auto-Response-Suppress': 'All' },
    });
  } catch {
    throw new AppError(
      'Email delivery is temporarily unavailable.',
      503,
      'AUTH_TEMPORARILY_UNAVAILABLE',
    );
  }
}

export const sendRegistrationOtp = (message) => sendAuthEmail({ ...message, kind: 'registration' });
