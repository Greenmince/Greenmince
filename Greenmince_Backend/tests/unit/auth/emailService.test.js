import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../../src/utils/AppError.js';
import {
  createSmtpTransport,
  sendRegistrationOtp,
} from '../../../src/services/auth/email.service.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';

const smtp = createEnabledAuthConfiguration().auth.smtp;
const baseMessage = {
  smtp,
  to: 'asha@example.test',
  name: 'Asha Nair',
  otp: '001234',
  expiresAt: new Date('2026-01-01T00:05:00.000Z'),
};

describe('registration email delivery', () => {
  it('creates a bounded authenticated SMTP transport with content access disabled', () => {
    const transport = createSmtpTransport(smtp);
    expect(transport.options).toMatchObject({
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
    expect(transport.options.tls?.rejectUnauthorized).not.toBe(false);
    transport.close();
  });

  it('sends a five-minute branded text and escaped HTML message through the injected transport', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: 'test-only' });
    await sendRegistrationOtp({ ...baseMessage, name: '<Asha & Co>', transport: { sendMail } });
    expect(sendMail).toHaveBeenCalledOnce();
    const message = sendMail.mock.calls[0][0];
    expect(message).toMatchObject({
      from: smtp.from,
      to: baseMessage.to,
      subject: 'Verify your Greenmince email',
    });
    expect(message.text).toContain('001234');
    expect(message.text).toContain('expires in five minutes');
    expect(message.html).toContain('&lt;Asha &amp; Co&gt;');
    expect(message.html).not.toContain('<Asha & Co>');
    expect(message.headers).toHaveProperty('X-Auto-Response-Suppress', 'All');
  });

  it('rejects malformed email payloads without contacting the mail transport', async () => {
    const sendMail = vi.fn();
    await expect(
      sendRegistrationOtp({ ...baseMessage, otp: '1234', transport: { sendMail } }),
    ).rejects.toThrow(TypeError);
    await expect(
      sendRegistrationOtp({
        ...baseMessage,
        to: { address: 'x@example.test' },
        transport: { sendMail },
      }),
    ).rejects.toThrow(TypeError);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('converts transport errors to a safe temporary failure without exposing provider details', async () => {
    const sendMail = vi.fn().mockRejectedValue(new Error('smtp password=synthetic-secret'));
    await expect(
      sendRegistrationOtp({ ...baseMessage, transport: { sendMail } }),
    ).rejects.toMatchObject({
      constructor: AppError,
      statusCode: 503,
      code: 'AUTH_TEMPORARILY_UNAVAILABLE',
      message: 'Email delivery is temporarily unavailable.',
    });
  });
});
