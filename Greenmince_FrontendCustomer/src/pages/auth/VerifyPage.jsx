import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import AuthLayout from '../../components/auth/AuthLayout.jsx';
import AuthSubmitButton from '../../components/auth/AuthSubmitButton.jsx';
import OtpInput from '../../components/auth/OtpInput.jsx';
import { AuthError, AuthStatus } from '../../components/auth/AuthFeedback.jsx';
import {
  authErrorMessage,
  isRateLimitFailure,
  verificationErrorMessage,
} from '../../features/auth/authForms.js';
import { useAuthFlow } from '../../features/auth/authFlowContext.js';
import {
  useResendGoogleEmailMutation,
  useResendPasswordRecoveryCodeMutation,
  useResendRegistrationCodeMutation,
  useVerifyGoogleEmailMutation,
  useVerifyPasswordRecoveryCodeMutation,
  useVerifyRegistrationCodeMutation,
} from '../../redux/api/authApi.js';

function useCountdown(flow) {
  const [now, setNow] = useState(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const expiresIn =
    flow?.expiresAt && now !== null
      ? Math.max(0, Math.ceil((new Date(flow.expiresAt).getTime() - now) / 1000))
      : null;
  const resendIn =
    now === null ? 60 : Math.max(0, 60 - Math.floor((now - (flow?.sentAt ?? now)) / 1000));
  return { expiresIn, resendIn };
}

export default function VerifyPage() {
  const navigate = useNavigate();
  const { flow, setFlow, clearFlow } = useAuthFlow();
  const [otp, setOtp] = useState('');
  const [otpTouched, setOtpTouched] = useState(false);
  const [otpError, setOtpError] = useState('');
  const [error, setError] = useState('');
  const [errorIsRateLimit, setErrorIsRateLimit] = useState(false);
  const [status, setStatus] = useState('');
  const [verifyRegistration, registration] = useVerifyRegistrationCodeMutation();
  const [verifyRecovery, recovery] = useVerifyPasswordRecoveryCodeMutation();
  const [verifyGoogle, google] = useVerifyGoogleEmailMutation();
  const [resendRegistration, registrationResend] = useResendRegistrationCodeMutation();
  const [resendRecovery, recoveryResend] = useResendPasswordRecoveryCodeMutation();
  const [resendGoogle, googleResend] = useResendGoogleEmailMutation();
  const { expiresIn, resendIn } = useCountdown(flow);
  const busy = registration.isLoading || recovery.isLoading || google.isLoading;
  const resendBusy =
    registrationResend.isLoading || recoveryResend.isLoading || googleResend.isLoading;
  const codeFeedback =
    otpError ||
    ([
      'Incorrect verification code. Please try again.',
      'Your verification code has expired. Request a new code.',
    ].includes(error)
      ? error
      : '');
  const title = useMemo(() => {
    if (flow?.type === 'registration') return 'Verify your email';
    if (flow?.type === 'google-email') return 'One more email check';
    return 'Verify recovery request';
  }, [flow?.type]);

  if (!flow?.challengeId || !['registration', 'google-email', 'recovery'].includes(flow.type)) {
    return (
      <AuthLayout title="Verification unavailable" eyebrow="Continue securely">
        <p className="text-sm leading-6 text-ink/70">
          This verification step is no longer available in this browser session. Start the request
          again to continue.
        </p>
        <Link className="button-primary mt-5 w-full" to="/account/login">
          Return to sign in
        </Link>
      </AuthLayout>
    );
  }

  async function verify(event) {
    event.preventDefault();
    if (busy || resendBusy) return;
    if (!/^\d{6}$/.test(otp)) {
      setOtpTouched(true);
      setOtpError('Please enter your six-digit verification code.');
      document.getElementById('verification-code-1')?.focus();
      return;
    }
    setOtpError('');
    if (!errorIsRateLimit) setError('');
    setStatus('');
    try {
      if (flow.type === 'registration') {
        await verifyRegistration({ challengeId: flow.challengeId, otp }).unwrap();
        setError('');
        setErrorIsRateLimit(false);
        clearFlow();
        navigate(flow.returnTo ?? '/', { replace: true });
      } else if (flow.type === 'google-email') {
        await verifyGoogle({ verificationChallengeId: flow.challengeId, otp }).unwrap();
        setError('');
        setErrorIsRateLimit(false);
        clearFlow();
        navigate(flow.returnTo ?? '/', { replace: true });
      } else {
        const resetGrant = await verifyRecovery({
          recoveryChallengeId: flow.challengeId,
          otp,
        }).unwrap();
        setError('');
        setErrorIsRateLimit(false);
        setFlow({ type: 'recovery', returnTo: flow.returnTo, expiresAt: resetGrant.expiresAt });
        setOtp('');
        navigate('/account/recovery/reset', { replace: true });
      }
    } catch (requestError) {
      setError(verificationErrorMessage(requestError, flow.type));
      setErrorIsRateLimit(isRateLimitFailure(requestError));
    }
  }

  async function resend() {
    if (resendIn > 0 || resendBusy) return;
    if (!errorIsRateLimit) setError('');
    try {
      let response;
      if (flow.type === 'registration')
        response = await resendRegistration({ challengeId: flow.challengeId }).unwrap();
      else if (flow.type === 'google-email')
        response = await resendGoogle({ verificationChallengeId: flow.challengeId }).unwrap();
      else response = await resendRecovery({ recoveryChallengeId: flow.challengeId }).unwrap();
      const expiresAt = response.parentExpiresAt ?? response.expiresAt ?? response.otpExpiresAt;
      setFlow((current) => ({ ...current, expiresAt, sentAt: Date.now() }));
      setStatus('If this request is eligible, a new code has been sent.');
      setOtp('');
      setOtpError('');
      setOtpTouched(false);
      setError('');
      setErrorIsRateLimit(false);
    } catch (requestError) {
      setError(
        flow.type === 'recovery'
          ? verificationErrorMessage(requestError, flow.type)
          : authErrorMessage(
              requestError,
              'We could not send another code yet. Please wait and try again.',
            ),
      );
      setErrorIsRateLimit(isRateLimitFailure(requestError));
    }
  }

  return (
    <AuthLayout title={title} eyebrow="Email verification">
      <p className="mb-5 text-sm leading-6 text-ink/65">
        Enter the six-digit code sent to{' '}
        {flow.email ? <strong>{flow.email}</strong> : 'your email address'}. Codes expire after five
        minutes.
      </p>
      {expiresIn !== null && (
        <p className="mb-4 text-xs text-ink/60">
          {expiresIn > 0
            ? `Verification request expires in ${Math.floor(expiresIn / 60)}:${String(expiresIn % 60).padStart(2, '0')}. The server checks the code expiry.`
            : 'This verification request may have expired. The server will confirm its status.'}
        </p>
      )}
      <form className="space-y-4" onSubmit={verify} noValidate>
        <OtpInput
          id="verification-code"
          value={otp}
          disabled={busy || resendBusy}
          error={codeFeedback}
          onChange={(nextOtp) => {
            setOtpTouched(true);
            setOtp(nextOtp);
            setOtpError(
              nextOtp.length === 6 || !otpTouched
                ? ''
                : 'Please enter your six-digit verification code.',
            );
            if (
              !errorIsRateLimit &&
              error !== 'Your verification code has expired. Request a new code.'
            ) {
              setError('');
            }
          }}
        />
        <AuthError>{codeFeedback ? '' : error}</AuthError>
        {status && <AuthStatus>{status}</AuthStatus>}
        <AuthSubmitButton loading={busy} disabled={resendBusy} loadingLabel="Verifying…">
          Verify code
        </AuthSubmitButton>
      </form>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
        <button
          type="button"
          className="font-semibold text-forest underline disabled:text-ink/40"
          disabled={resendIn > 0 || resendBusy}
          onClick={resend}
        >
          {resendBusy
            ? 'Sending…'
            : resendIn > 0
              ? `Resend available in ${resendIn}s`
              : 'Resend code'}
        </button>
        <Link
          className="text-ink/65 underline"
          to={flow.type === 'recovery' ? '/account/recovery' : '/account/login'}
          onClick={clearFlow}
        >
          Start over
        </Link>
      </div>
    </AuthLayout>
  );
}
