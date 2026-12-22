import { useState } from 'react';
import { Link } from 'react-router';
import AuthLayout from '../../components/auth/AuthLayout.jsx';
import AuthSubmitButton from '../../components/auth/AuthSubmitButton.jsx';
import {
  AuthError,
  AuthStatus,
  PasswordField,
  PasswordRequirements,
} from '../../components/auth/AuthFeedback.jsx';
import {
  passwordResetErrorMessage,
  resetFormSchema,
  safeReturnPath,
} from '../../features/auth/authForms.js';
import { useAuthFlow } from '../../features/auth/authFlowContext.js';
import { useValidatedForm } from '../../features/auth/useValidatedForm.js';
import { useResetCustomerPasswordMutation } from '../../redux/api/authApi.js';
import { usePreparePreauthContextMutation } from '../../redux/api/baseApi.js';

export default function ResetPasswordPage() {
  const { flow, clearFlow } = useAuthFlow();
  const [reset, result] = useResetCustomerPasswordMutation();
  const [preparePreauth] = usePreparePreauthContextMutation();
  const { values, errors, change, blur, validate, clear } = useValidatedForm(resetFormSchema, {
    password: '',
    confirmPassword: '',
  });
  const [error, setError] = useState('');
  const [complete, setComplete] = useState(false);
  const [preparingSignIn, setPreparingSignIn] = useState(false);
  const [signInContextError, setSignInContextError] = useState('');
  const [returnTo, setReturnTo] = useState('/');

  async function submit(event) {
    event.preventDefault();
    if (result.isLoading) return;
    const parsed = validate(event.currentTarget);
    if (!parsed) return;
    setError('');
    try {
      await reset({ newPassword: parsed.password }).unwrap();
      setReturnTo(safeReturnPath(flow?.returnTo));
      clear();
      clearFlow();
      setComplete(true);
      setPreparingSignIn(true);
      try {
        await preparePreauth().unwrap();
      } catch {
        setSignInContextError(
          'Your password was updated. Secure sign-in setup could not finish yet. Continue to sign in and try again.',
        );
      } finally {
        setPreparingSignIn(false);
      }
    } catch (requestError) {
      setError(passwordResetErrorMessage(requestError));
    }
  }

  return (
    <AuthLayout
      title={complete ? 'Password updated' : 'Choose a new password'}
      eyebrow="Account recovery"
    >
      {complete ? (
        <>
          <p className="text-sm leading-6 text-ink/70">
            Your password was reset. Sign in with your new password to continue.
          </p>
          {preparingSignIn ? (
            <AuthStatus>Preparing secure sign-in…</AuthStatus>
          ) : (
            <>
              {signInContextError && <AuthError>{signInContextError}</AuthError>}
              <Link
                className="button-primary mt-5 w-full"
                to="/account/login"
                state={{ from: returnTo }}
              >
                Return to sign in
              </Link>
            </>
          )}
        </>
      ) : flow?.type !== 'recovery' ? (
        <>
          <p className="text-sm leading-6 text-ink/70">
            Start a recovery request and verify its email code before choosing a new password.
          </p>
          <Link className="button-primary mt-5 w-full" to="/account/recovery">
            Start password recovery
          </Link>
        </>
      ) : (
        <form className="space-y-4" onSubmit={submit} noValidate>
          <PasswordField
            id="reset-password"
            label="New password"
            autoComplete="new-password"
            describedBy="reset-password-requirements"
            value={values.password}
            error={errors.password}
            onBlur={() => blur('password')}
            onChange={(event) => {
              setError('');
              change('password', event.target.value);
            }}
          />
          <PasswordRequirements id="reset-password-requirements" password={values.password} />
          <PasswordField
            id="reset-confirm"
            label="Confirm new password"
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
          <AuthSubmitButton loading={result.isLoading} loadingLabel="Updating password…">
            Update password
          </AuthSubmitButton>
        </form>
      )}
    </AuthLayout>
  );
}
