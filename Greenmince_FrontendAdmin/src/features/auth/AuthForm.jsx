import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useSelector } from 'react-redux';
import { safeInternalPath } from '../../routing/safeInternalPath.js';
import { Button } from '../../components/common/Button.jsx';
import { Dialog } from '../../components/common/Dialog.jsx';
import { Field } from '../../components/common/Field.jsx';
import { Notice } from '../../components/common/Notice.jsx';
import { PasswordField } from '../../components/common/PasswordField.jsx';
import {
  forgetTransientValue,
  readTransientValue,
  stashCredential,
} from '../../state/privateContext.js';
import {
  useChangePasswordMutation,
  useForgotPasswordMutation,
  useLoginMutation,
  useLogoutAllMutation,
  useRegisterAdminMutation,
  useResetPasswordMutation,
  useResendRegistrationMutation,
  useResendResetMutation,
  useVerifyRegistrationMutation,
  useVerifyResetMutation,
} from './authApi.js';
import { adminPasswordSchema, otpSchema, validateEmail } from './validation.js';

const passwordHint = 'At least 15 characters; maximum 72 UTF-8 bytes. No composition rules.';
const RESEND_COOLDOWN_MS = 60_000;

export function AuthForm({ mode }) {
  const [values, setValues] = useState({});
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (cooldownUntil <= Date.now()) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [cooldownUntil]);
  const navigate = useNavigate();
  const location = useLocation();
  const flowKey = new URLSearchParams(location.search).get('flow');
  const flowChallenge = readTransientValue(flowKey)?.challengeId;
  const challengeId = flowChallenge || values.challengeId;
  useEffect(() => () => forgetTransientValue(flowKey), [flowKey]);
  const session = useSelector((state) => state.adminSession);
  const [login] = useLoginMutation();
  const [registerAdmin] = useRegisterAdminMutation();
  const [verifyRegistration] = useVerifyRegistrationMutation();
  const [resendRegistration] = useResendRegistrationMutation();
  const [forgotPassword] = useForgotPasswordMutation();
  const [resendReset] = useResendResetMutation();
  const [verifyReset] = useVerifyResetMutation();
  const [resetPassword] = useResetPasswordMutation();
  const [changePassword] = useChangePasswordMutation();
  const set = (key) => (event) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));
  const invoke = async (operation, args, message, destination) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await operation(args).unwrap();
      if (message) setNotice(message);
      if (destination) navigate(destination, { replace: true });
      return result;
    } catch (failure) {
      const wait = failure?.retryAfter ? ` Try again after ${failure.retryAfter}.` : '';
      if (failure?.retryAfter) {
        const seconds = Number(failure.retryAfter);
        const until = Number.isFinite(seconds)
          ? Date.now() + seconds * 1000
          : Date.parse(failure.retryAfter);
        if (Number.isFinite(until)) {
          setNow(Date.now());
          setCooldownUntil(until);
        }
      }
      const mapped = {
        OTP_EXPIRED: 'That code has expired. Request a new code.',
        OTP_INVALID: 'That code is not valid. Check it and try again.',
        RATE_LIMIT_EXCEEDED: 'Too many attempts. Try again later.',
        AUTH_CONTEXT_INVALID: 'This security context expired. Start the flow again.',
      };
      setError(`${mapped[failure?.code] ?? failure?.message ?? 'Request failed.'}${wait}`);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (mode === 'login') {
      if (!validateEmail(values.email ?? '') || !values.password)
        return setError('Enter a valid email and password.');
      const result = await invoke(
        login,
        stashCredential({ email: values.email, password: values.password }),
      );
      if (result) navigate(safeInternalPath(location.state?.from) ?? '/', { replace: true });
    } else if (mode === 'register') {
      const parsed = adminPasswordSchema.safeParse(values.password ?? '');
      if (!values.name?.trim() || !validateEmail(values.email ?? '') || !parsed.success)
        return setError(parsed.error?.issues[0]?.message ?? 'Enter your name and a valid email.');
      const result = await invoke(
        registerAdmin,
        stashCredential({ name: values.name, email: values.email, password: values.password }),
      );
      if (result?.challengeId) {
        const key = stashCredential({ challengeId: result.challengeId });
        navigate(`/verify-registration?flow=${encodeURIComponent(key)}`);
      } else if (!result) setError((current) => current || 'Unable to begin registration.');
    } else if (mode === 'verify-registration' || mode === 'verify-reset') {
      if (!otpSchema.safeParse(values.otp ?? '').success) return setError('Enter all six digits.');
      if (!challengeId) return setError('The verification request is missing. Start again.');
      const result = await invoke(
        mode === 'verify-registration' ? verifyRegistration : verifyReset,
        stashCredential(
          mode === 'verify-registration'
            ? { challengeId, otp: values.otp }
            : { recoveryChallengeId: challengeId, otp: values.otp },
        ),
      );
      if (result?.resetAuthorized === true && mode === 'verify-reset')
        navigate('/reset-password', { replace: true });
      if (result && mode === 'verify-registration') navigate('/', { replace: true });
      if (result?.resetAuthorized === false)
        setNotice(
          'If the recovery request is eligible, the code can be verified. Request another code if this one has expired.',
        );
    } else if (mode === 'forgot') {
      if (!validateEmail(values.email ?? '')) return setError('Enter a valid email address.');
      const result = await invoke(
        forgotPassword,
        stashCredential({ email: values.email }),
        'If the address is eligible, a recovery code has been sent.',
      );
      if (result?.recoveryChallengeId) {
        const key = stashCredential({ challengeId: result.recoveryChallengeId });
        navigate(`/verify-reset?flow=${encodeURIComponent(key)}`);
      }
    } else if (mode === 'reset-password' || mode === 'change-password') {
      const parsed = adminPasswordSchema.safeParse(values.newPassword ?? '');
      if (!parsed.success) return setError(parsed.error.issues[0].message);
      if (mode === 'change-password' && !values.currentPassword)
        return setError('Enter your current password.');
      const result = await invoke(
        mode === 'reset-password' ? resetPassword : changePassword,
        stashCredential(
          mode === 'reset-password'
            ? { newPassword: values.newPassword }
            : { currentPassword: values.currentPassword, newPassword: values.newPassword },
        ),
        mode === 'reset-password'
          ? 'Password updated. Sign in with your new password.'
          : 'Password changed. Sign in again.',
      );
      if (result) navigate('/login', { replace: true });
    }
  };
  if (mode === 'login' && session.status === 'authenticated') return <Navigate to="/" replace />;
  const labels = {
    login: ['Administrator sign in', 'Sign in'],
    register: ['Administrator registration', 'Create account'],
    'verify-registration': ['Verify your email', 'Verify email'],
    forgot: ['Recover your account', 'Send recovery code'],
    'verify-reset': ['Verify recovery code', 'Verify code'],
    'reset-password': ['Choose a new password', 'Reset password'],
    'change-password': ['Change password', 'Update password'],
  };
  const cooldownSeconds = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
  return (
    <section className="auth-card">
      <p className="eyebrow">GREENMINCE ADMIN</p>
      <h1>{labels[mode]?.[0]}</h1>
      <p className="muted">
        {mode.includes('password') && mode !== 'change-password'
          ? passwordHint
          : 'Secure access for authorized administrators.'}
      </p>
      <form onSubmit={submit} noValidate>
        {mode === 'register' && (
          <Field
            id="name"
            label="Full name"
            autoComplete="name"
            value={values.name ?? ''}
            onChange={set('name')}
          />
        )}
        {['login', 'register', 'forgot'].includes(mode) && (
          <Field
            id="email"
            label="Administrator email"
            type="email"
            autoComplete="email"
            value={values.email ?? ''}
            onChange={set('email')}
          />
        )}
        {mode === 'login' && (
          <PasswordField
            id="password"
            label="Password"
            autoComplete="current-password"
            value={values.password ?? ''}
            onChange={set('password')}
          />
        )}
        {['register', 'reset-password', 'change-password'].includes(mode) && (
          <>
            {mode === 'change-password' && (
              <PasswordField
                id="currentPassword"
                label="Current password"
                autoComplete="current-password"
                value={values.currentPassword ?? ''}
                onChange={set('currentPassword')}
              />
            )}
            <PasswordField
              id="newPassword"
              label="New password"
              autoComplete="new-password"
              aria-describedby="password-policy"
              value={values.newPassword ?? (mode === 'register' ? values.password : '') ?? ''}
              onChange={set(mode === 'register' ? 'password' : 'newPassword')}
            />
            <small id="password-policy" className="field-help">
              {passwordHint}
            </small>
          </>
        )}
        {['verify-registration', 'verify-reset'].includes(mode) && (
          <>
            {!flowChallenge && (
              <Field
                id="challengeId"
                label="Challenge ID"
                value={values.challengeId ?? ''}
                onChange={set('challengeId')}
              />
            )}
            <Field
              id="otp"
              label="Six-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="[0-9]{6}"
              value={values.otp ?? ''}
              onChange={(event) =>
                setValues((v) => ({
                  ...v,
                  otp: event.target.value.replace(/\D/gu, '').slice(0, 6),
                }))
              }
            />
          </>
        )}
        <Notice>{error}</Notice>
        <Notice tone="success">{notice}</Notice>
        <Button disabled={busy}>{busy ? 'Please wait…' : labels[mode]?.[1]}</Button>
      </form>
      {mode === 'login' && (
        <div className="auth-links">
          <Link to="/forgot-password">Forgot password?</Link>
          <Link to="/register">Register</Link>
        </div>
      )}
      {mode === 'verify-registration' && (
        <button
          className="text-button"
          disabled={busy || cooldownSeconds > 0}
          onClick={async () => {
            const result = await invoke(
              resendRegistration,
              stashCredential({
                challengeId,
              }),
              'A new code was requested.',
            );
            if (result) {
              setNow(Date.now());
              setCooldownUntil(Date.now() + RESEND_COOLDOWN_MS);
            }
          }}
        >
          {cooldownSeconds ? `Resend in ${cooldownSeconds}s` : 'Resend code'}
        </button>
      )}
      {mode === 'verify-reset' && (
        <button
          className="text-button"
          disabled={busy || cooldownSeconds > 0}
          onClick={async () => {
            const result = await invoke(
              resendReset,
              stashCredential({
                recoveryChallengeId: challengeId,
              }),
              'If eligible, a new code was requested.',
            );
            if (result) {
              setNow(Date.now());
              setCooldownUntil(Date.now() + RESEND_COOLDOWN_MS);
            }
          }}
        >
          {cooldownSeconds ? `Resend in ${cooldownSeconds}s` : 'Resend recovery code'}
        </button>
      )}
      {mode === 'forgot' && <Link to="/login">Return to sign in</Link>}
    </section>
  );
}

export function AccountSecurity() {
  const [logoutAll] = useLogoutAllMutation();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmAll, setConfirmAll] = useState(false);
  return (
    <div className="account-actions">
      <AuthForm mode="change-password" />
      <Button variant="secondary" disabled={busy} onClick={() => setConfirmAll(true)}>
        Sign out all sessions
      </Button>
      {confirmAll && (
        <Dialog
          title="Sign out all sessions?"
          description="Every active administrator session will be revoked. You will need to sign in again."
          onCancel={() => setConfirmAll(false)}
        >
          <Button variant="secondary" onClick={() => setConfirmAll(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await logoutAll().unwrap();
                window.location.assign('/login');
              } catch {
                setMessage('Unable to sign out other sessions. Try again.');
                setConfirmAll(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            Sign out all sessions
          </Button>
        </Dialog>
      )}
      <Notice>{message}</Notice>
    </div>
  );
}
