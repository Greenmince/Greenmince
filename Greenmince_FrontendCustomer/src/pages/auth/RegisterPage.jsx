import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import AuthLayout from '../../components/auth/AuthLayout.jsx';
import GoogleSignInButton from '../../components/auth/GoogleSignInButton.jsx';
import AuthSubmitButton from '../../components/auth/AuthSubmitButton.jsx';
import {
  AuthError,
  FormField,
  PasswordField,
  PasswordRequirements,
} from '../../components/auth/AuthFeedback.jsx';
import {
  authErrorMessage,
  registrationFormSchema,
  safeReturnPath,
} from '../../features/auth/authForms.js';
import { useAuthFlow } from '../../features/auth/authFlowContext.js';
import { useValidatedForm } from '../../features/auth/useValidatedForm.js';
import { useRegisterCustomerMutation } from '../../redux/api/authApi.js';

const emptyForm = { name: '', email: '', mobile: '', password: '', confirmPassword: '' };

export default function RegisterPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setFlow } = useAuthFlow();
  const [register, result] = useRegisterCustomerMutation();
  const { values, errors, change, blur, validate, clear } = useValidatedForm(
    registrationFormSchema,
    emptyForm,
  );
  const [error, setError] = useState('');
  const destination = safeReturnPath(location.state?.from);

  async function submit(event) {
    event.preventDefault();
    if (result.isLoading) return;
    const parsed = validate(event.currentTarget);
    if (!parsed) return;
    setError('');
    const body = {
      name: parsed.name,
      email: parsed.email,
      mobile: parsed.mobile,
      password: parsed.password,
    };
    try {
      const response = await register(body).unwrap();
      clear();
      setFlow({
        type: 'registration',
        challengeId: response.challengeId,
        expiresAt: response.expiresAt,
        sentAt: Date.now(),
        email: parsed.email,
        returnTo: destination,
      });
      navigate('/account/verify');
    } catch (requestError) {
      setError(
        authErrorMessage(
          requestError,
          'We could not start registration. Please review your details and try again.',
        ),
      );
    }
  }

  return (
    <AuthLayout title="Create your account" eyebrow="Join Greenmince">
      <p className="mb-5 text-sm leading-6 text-ink/65">
        Enter your details to get started. We’ll verify your email before signing you in.
      </p>
      <form className="space-y-3.5" onSubmit={submit} noValidate>
        <FormField
          id="register-name"
          label="Full name"
          autoComplete="name"
          required
          value={values.name}
          error={errors.name}
          onBlur={() => blur('name')}
          onChange={(event) => {
            setError('');
            change('name', event.target.value);
          }}
        />
        <FormField
          id="register-email"
          label="Email address"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          value={values.email}
          error={errors.email}
          onBlur={() => blur('email')}
          onChange={(event) => {
            setError('');
            change('email', event.target.value);
          }}
        />
        <FormField
          id="register-mobile"
          label="Mobile number"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          required
          value={values.mobile}
          error={errors.mobile}
          onBlur={() => blur('mobile')}
          onChange={(event) => {
            setError('');
            change('mobile', event.target.value);
          }}
        />
        <PasswordField
          id="register-password"
          label="Password"
          autoComplete="new-password"
          describedBy="register-password-requirements"
          value={values.password}
          error={errors.password}
          onBlur={() => blur('password')}
          onChange={(event) => {
            setError('');
            change('password', event.target.value);
          }}
        />
        <PasswordRequirements id="register-password-requirements" password={values.password} />
        <PasswordField
          id="register-confirm-password"
          label="Confirm password"
          autoComplete="new-password"
          value={values.confirmPassword}
          error={errors.confirmPassword}
          onBlur={() => blur('confirmPassword')}
          onChange={(event) => {
            setError('');
            change('confirmPassword', event.target.value);
          }}
        />
        <AuthError>{error}</AuthError>
        <AuthSubmitButton loading={result.isLoading} loadingLabel="Creating account…">
          Create account
        </AuthSubmitButton>
      </form>
      <div className="my-5 flex items-center gap-3 text-xs text-ink/45">
        <span className="h-px flex-1 bg-line" />
        OR
        <span className="h-px flex-1 bg-line" />
      </div>
      <GoogleSignInButton
        onSignedIn={() => navigate(destination, { replace: true })}
        onVerification={(flow) => {
          setFlow({ ...flow, sentAt: Date.now(), returnTo: destination });
          navigate('/account/verify');
        }}
      />
      <p className="mt-5 text-center text-sm text-ink/70">
        Already registered?{' '}
        <Link
          className="font-semibold text-forest underline"
          to="/account/login"
          state={{ from: destination }}
        >
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
