import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import AuthLayout from '../../components/auth/AuthLayout.jsx';
import GoogleSignInButton from '../../components/auth/GoogleSignInButton.jsx';
import AuthSubmitButton from '../../components/auth/AuthSubmitButton.jsx';
import { AuthError, FormField, PasswordField } from '../../components/auth/AuthFeedback.jsx';
import {
  authErrorMessage,
  isRateLimitFailure,
  loginFormSchema,
  safeReturnPath,
} from '../../features/auth/authForms.js';
import { useAuthFlow } from '../../features/auth/authFlowContext.js';
import { useValidatedForm } from '../../features/auth/useValidatedForm.js';
import { useLoginCustomerMutation } from '../../redux/api/authApi.js';
import { advanceAuthOperationEpoch } from '../../redux/api/session.js';

export default function SignInPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setFlow } = useAuthFlow();
  const [login, result] = useLoginCustomerMutation();
  const { values, errors, change, blur, validate } = useValidatedForm(loginFormSchema, {
    email: '',
    password: '',
  });
  const [error, setError] = useState('');
  const [errorIsRateLimit, setErrorIsRateLimit] = useState(false);
  const [authRevision, setAuthRevision] = useState(0);
  const [googleErrorRevision, setGoogleErrorRevision] = useState(0);
  const authRevisionRef = useRef(0);
  const [cancelSignal, setCancelSignal] = useState(0);
  const googleBusy = useRef(false);
  const destination = safeReturnPath(location.state?.from);

  function switchAuthenticationOperation() {
    authRevisionRef.current = advanceAuthOperationEpoch();
    setAuthRevision(authRevisionRef.current);
    if (googleBusy.current) {
      setCancelSignal((value) => value + 1);
      googleBusy.current = false;
    }
    return authRevisionRef.current;
  }

  function beginGoogleOperation() {
    const revision = switchAuthenticationOperation();
    if (!errorIsRateLimit) setError('');
    return revision;
  }

  async function submit(event) {
    event.preventDefault();
    if (result.isLoading) return;
    const parsed = validate(event.currentTarget);
    if (!parsed) return;
    switchAuthenticationOperation();
    setGoogleErrorRevision((value) => value + 1);
    const operationRevision = authRevisionRef.current;
    if (!errorIsRateLimit) setError('');
    try {
      await login(parsed).unwrap();
      if (authRevisionRef.current !== operationRevision) return;
      setError('');
      setErrorIsRateLimit(false);
      setFlow(null);
      navigate(destination, { replace: true });
    } catch (requestError) {
      if (authRevisionRef.current === operationRevision) {
        setError(authErrorMessage(requestError, 'Email or password is incorrect.'));
        setErrorIsRateLimit(isRateLimitFailure(requestError));
      }
    }
  }

  function beginVerification(flow) {
    setFlow({ ...flow, returnTo: destination, sentAt: Date.now() });
    navigate('/account/verify');
  }

  return (
    <AuthLayout title="Welcome back" eyebrow="Customer sign in">
      <p className="mb-6 text-sm leading-6 text-ink/65">
        Sign in to continue to your Greenmince account.
      </p>
      <form className="space-y-4" onSubmit={submit} noValidate>
        <FormField
          id="login-email"
          label="Email address"
          type="email"
          inputMode="email"
          autoComplete="username"
          required
          value={values.email}
          error={errors.email}
          onBlur={() => blur('email')}
          onChange={(event) => {
            switchAuthenticationOperation();
            setGoogleErrorRevision((value) => value + 1);
            if (!errorIsRateLimit) setError('');
            change('email', event.target.value);
          }}
        />
        <PasswordField
          id="login-password"
          label="Password"
          autoComplete="current-password"
          value={values.password}
          error={errors.password}
          onBlur={() => blur('password')}
          onChange={(event) => {
            switchAuthenticationOperation();
            setGoogleErrorRevision((value) => value + 1);
            if (!errorIsRateLimit) setError('');
            change('password', event.target.value);
          }}
        />
        <div className="text-right">
          <Link
            className="text-sm font-semibold text-forest underline"
            to="/account/recovery"
            state={{ from: destination }}
          >
            Forgot password?
          </Link>
        </div>
        <AuthError>{error}</AuthError>
        <AuthSubmitButton loading={result.isLoading} loadingLabel="Signing in…">
          Sign in
        </AuthSubmitButton>
      </form>
      <div className="my-6 flex items-center gap-3 text-xs text-ink/45">
        <span className="h-px flex-1 bg-line" />
        OR
        <span className="h-px flex-1 bg-line" />
      </div>
      <GoogleSignInButton
        authRevision={authRevision}
        clearErrorSignal={googleErrorRevision}
        cancelSignal={cancelSignal}
        onBusyChange={(busy) => {
          googleBusy.current = busy;
        }}
        onOperationStart={beginGoogleOperation}
        onSignedIn={() => navigate(destination, { replace: true })}
        onVerification={beginVerification}
      />
      <p className="mt-6 text-center text-sm text-ink/70">
        New to Greenmince?{' '}
        <Link
          className="font-semibold text-forest underline"
          to="/account/register"
          state={{ from: destination }}
        >
          Create an account
        </Link>
      </p>
    </AuthLayout>
  );
}
