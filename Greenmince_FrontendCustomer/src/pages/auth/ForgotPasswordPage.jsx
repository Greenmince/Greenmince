import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import AuthLayout from '../../components/auth/AuthLayout.jsx';
import AuthSubmitButton from '../../components/auth/AuthSubmitButton.jsx';
import { AuthError, FormField } from '../../components/auth/AuthFeedback.jsx';
import {
  recoveryErrorMessage,
  isRateLimitFailure,
  recoveryFormSchema,
  safeReturnPath,
} from '../../features/auth/authForms.js';
import { useAuthFlow } from '../../features/auth/authFlowContext.js';
import { useValidatedForm } from '../../features/auth/useValidatedForm.js';
import { useForgotCustomerPasswordMutation } from '../../redux/api/authApi.js';

export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setFlow } = useAuthFlow();
  const [forgot, result] = useForgotCustomerPasswordMutation();
  const { values, errors, change, blur, validate } = useValidatedForm(recoveryFormSchema, {
    email: '',
  });
  const [error, setError] = useState('');
  const [errorIsRateLimit, setErrorIsRateLimit] = useState(false);
  const requestRevision = useRef(0);
  const destination = safeReturnPath(location.state?.from);

  async function submit(event) {
    event.preventDefault();
    if (result.isLoading) return;
    const parsed = validate(event.currentTarget);
    if (!parsed) return;
    const startedAtRevision = requestRevision.current;
    if (!errorIsRateLimit) setError('');
    try {
      const response = await forgot(parsed).unwrap();
      if (requestRevision.current !== startedAtRevision) return;
      setError('');
      setErrorIsRateLimit(false);
      setFlow({
        type: 'recovery',
        challengeId: response.recoveryChallengeId,
        expiresAt: response.expiresAt,
        sentAt: Date.now(),
        email: parsed.email,
        returnTo: destination,
      });
      navigate('/account/verify');
    } catch (requestError) {
      if (requestRevision.current === startedAtRevision) {
        setError(recoveryErrorMessage(requestError));
        setErrorIsRateLimit(isRateLimitFailure(requestError));
      }
    }
  }

  return (
    <AuthLayout title="Reset your password" eyebrow="Account recovery">
      <p className="mb-5 text-sm leading-6 text-ink/65">
        If the address is eligible, we’ll send a recovery code. The same message is shown for every
        address.
      </p>
      <form className="space-y-4" onSubmit={submit} noValidate>
        <FormField
          id="recovery-email"
          label="Email address"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          value={values.email}
          error={errors.email}
          onBlur={() => blur('email')}
          onChange={(event) => {
            requestRevision.current += 1;
            if (!errorIsRateLimit) setError('');
            change('email', event.target.value);
          }}
        />
        <AuthError>{error}</AuthError>
        <AuthSubmitButton loading={result.isLoading} loadingLabel="Sending request…">
          Continue
        </AuthSubmitButton>
      </form>
      <p className="mt-5 text-center text-sm text-ink/70">
        <Link
          className="font-semibold text-forest underline"
          to="/account/login"
          state={{ from: destination }}
        >
          Back to sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
