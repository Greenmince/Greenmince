import { useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router';
import { Link } from 'react-router';
import { LogOut, ShieldCheck, UserRound } from 'lucide-react';
import AuthLayout from '../../components/auth/AuthLayout.jsx';
import GoogleSignInButton from '../../components/auth/GoogleSignInButton.jsx';
import AuthSubmitButton from '../../components/auth/AuthSubmitButton.jsx';
import {
  AuthError,
  AuthStatus,
  FormField,
  PasswordField,
  PasswordRequirements,
} from '../../components/auth/AuthFeedback.jsx';
import {
  authErrorMessage,
  profileFormSchema,
  reauthenticationFormSchema,
  resetFormSchema,
} from '../../features/auth/authForms.js';
import { useValidatedForm } from '../../features/auth/useValidatedForm.js';
import {
  useChangeCustomerPasswordMutation,
  useLogoutEverywhereMutation,
  useReauthenticateWithPasswordMutation,
  useUpdateCustomerProfileMutation,
  useSetCustomerPasswordMutation,
  useUnlinkGoogleAccountMutation,
} from '../../redux/api/authApi.js';
import { useLogoutMutation } from '../../redux/api/baseApi.js';

function PasswordAction({
  operation,
  title,
  description,
  setPassword = false,
  skipReauth = false,
}) {
  const [reauthenticate, authResult] = useReauthenticateWithPasswordMutation();
  const [changePassword, passwordResult] = useChangeCustomerPasswordMutation();
  const [setPasswordMutation, setPasswordResult] = useSetCustomerPasswordMutation();
  const reauthForm = useValidatedForm(reauthenticationFormSchema, { password: '' });
  const passwordForm = useValidatedForm(resetFormSchema, { password: '', confirmPassword: '' });
  const [step, setStep] = useState(skipReauth ? 'new' : 'reauth');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  async function verifyPassword(event) {
    event.preventDefault();
    if (authResult.isLoading) return;
    const parsed = reauthForm.validate(event.currentTarget);
    if (!parsed) return;
    setError('');
    try {
      await reauthenticate({ password: parsed.password, operation }).unwrap();
      reauthForm.clear();
      setStep('new');
    } catch (requestError) {
      setError(authErrorMessage(requestError, 'We could not verify that password.'));
    }
  }

  async function submitNewPassword(event) {
    event.preventDefault();
    if (passwordResult.isLoading || setPasswordResult.isLoading) return;
    const parsed = passwordForm.validate(event.currentTarget);
    if (!parsed) return;
    setError('');
    try {
      if (setPassword) await setPasswordMutation({ newPassword: parsed.password }).unwrap();
      else await changePassword({ newPassword: parsed.password }).unwrap();
      passwordForm.clear();
      setStatus('Password updated. Sign in again to continue.');
      setStep('done');
    } catch (requestError) {
      setError(authErrorMessage(requestError, 'We could not update the password.'));
    }
  }

  return (
    <section className="rounded-xl border border-line p-4 sm:p-5">
      <h2 className="font-display text-xl text-ink">{title}</h2>
      <p className="mt-1 text-sm leading-6 text-ink/65">{description}</p>
      {step === 'reauth' && (
        <form className="mt-4 space-y-3" onSubmit={verifyPassword}>
          <PasswordField
            id={`${operation}-current-password`}
            label="Current password"
            autoComplete="current-password"
            value={reauthForm.values.password}
            error={reauthForm.errors.password}
            onBlur={() => reauthForm.blur('password')}
            onChange={(event) => {
              setError('');
              reauthForm.change('password', event.target.value);
            }}
          />
          <AuthError>{error}</AuthError>
          <AuthSubmitButton
            className="button-secondary w-full"
            loading={authResult.isLoading}
            loadingLabel="Verifying…"
          >
            Verify and continue
          </AuthSubmitButton>
        </form>
      )}
      {step === 'new' && (
        <form className="mt-4 space-y-3" onSubmit={submitNewPassword}>
          <PasswordField
            id={`${operation}-new-password`}
            label="New password"
            autoComplete="new-password"
            describedBy={`${operation}-password-requirements`}
            value={passwordForm.values.password}
            error={passwordForm.errors.password}
            onBlur={() => passwordForm.blur('password')}
            onChange={(event) => {
              setError('');
              passwordForm.change('password', event.target.value);
            }}
          />
          <PasswordRequirements
            id={`${operation}-password-requirements`}
            password={passwordForm.values.password}
          />
          <PasswordField
            id={`${operation}-confirm-password`}
            label="Confirm new password"
            autoComplete="new-password"
            value={passwordForm.values.confirmPassword}
            error={passwordForm.errors.confirmPassword}
            onBlur={() => passwordForm.blur('confirmPassword')}
            onChange={(event) => {
              setError('');
              passwordForm.change('confirmPassword', event.target.value);
            }}
          />
          <AuthError>{error}</AuthError>
          <AuthSubmitButton
            className="button-primary w-full"
            loading={passwordResult.isLoading || setPasswordResult.isLoading}
            loadingLabel="Updating…"
          >
            Update password
          </AuthSubmitButton>
        </form>
      )}
      {step === 'done' && <AuthStatus>{status}</AuthStatus>}
    </section>
  );
}

export default function CustomerAreaPage() {
  const navigate = useNavigate();
  const profile = useSelector((state) => state.session.user);
  const profileForm = useValidatedForm(profileFormSchema, {
    name: profile?.name ?? '',
    mobile: profile?.mobile ?? '',
  });
  const [logout, logoutState] = useLogoutMutation();
  const [logoutAll, logoutAllState] = useLogoutEverywhereMutation();
  const [updateProfile, updateResult] = useUpdateCustomerProfileMutation();
  const [unlinkGoogle, unlinkResult] = useUnlinkGoogleAccountMutation();
  const [reauthenticate, reauthResult] = useReauthenticateWithPasswordMutation();
  const [profileMessage, setProfileMessage] = useState('');
  const [securityError, setSecurityError] = useState('');
  const linkForm = useValidatedForm(reauthenticationFormSchema, { password: '' });
  const [linkReady, setLinkReady] = useState(false);
  const unlinkForm = useValidatedForm(reauthenticationFormSchema, { password: '' });
  const [googlePasswordReady, setGooglePasswordReady] = useState(false);

  async function saveProfile(event) {
    event.preventDefault();
    setProfileMessage('');
    const parsed = profileForm.validate(event.currentTarget);
    if (!parsed) return;
    const body = {
      ...(parsed.name !== profile?.name ? { name: parsed.name } : {}),
      ...(parsed.mobile && parsed.mobile !== profile?.mobile ? { mobile: parsed.mobile } : {}),
    };
    if (!Object.keys(body).length) {
      setProfileMessage('There are no profile changes to save.');
      return;
    }
    try {
      const result = await updateProfile(body).unwrap();
      profileForm.setValues({ name: result.user.name, mobile: result.user.mobile ?? '' });
      setProfileMessage('Your profile was updated.');
    } catch {
      setProfileMessage('We could not update your profile. Check the details and try again.');
    }
  }

  async function beginLink(event) {
    event.preventDefault();
    if (reauthResult.isLoading) return;
    const parsed = linkForm.validate(event.currentTarget);
    if (!parsed) return;
    setSecurityError('');
    try {
      await reauthenticate({ password: parsed.password, operation: 'link_google' }).unwrap();
      linkForm.clear();
      setLinkReady(true);
    } catch (requestError) {
      setSecurityError(authErrorMessage(requestError, 'We could not verify your account.'));
    }
  }

  async function confirmUnlink(event) {
    event.preventDefault();
    if (reauthResult.isLoading || unlinkResult.isLoading) return;
    const parsed = unlinkForm.validate(event.currentTarget);
    if (!parsed) return;
    if (
      !window.confirm(
        'Remove the linked Google sign-in method? You will be signed out after the change.',
      )
    )
      return;
    setSecurityError('');
    try {
      await reauthenticate({ password: parsed.password, operation: 'unlink_google' }).unwrap();
      await unlinkGoogle().unwrap();
      navigate('/', { replace: true });
    } catch (requestError) {
      setSecurityError(
        authErrorMessage(
          requestError,
          'Google could not be unlinked. Your account was not changed.',
        ),
      );
    } finally {
      unlinkForm.clear();
    }
  }

  async function signOut(all = false) {
    try {
      if (all) await logoutAll().unwrap();
      else await logout().unwrap();
    } catch {
      // Both mutations clear local private state even if the server is unavailable.
    }
    navigate('/', { replace: true });
  }

  return (
    <AuthLayout title="Your account" eyebrow="Customer account">
      {profile && (
        <div className="space-y-6">
          <section className="flex items-start gap-3 rounded-xl bg-sage/60 p-4">
            <UserRound aria-hidden="true" className="mt-1 size-5 text-forest" />
            <div className="min-w-0">
              <p className="font-semibold text-ink">{profile.name}</p>
              <p className="break-all text-sm text-ink/65">{profile.email}</p>
            </div>
          </section>
          <section className="rounded-xl border border-line bg-surface p-4 sm:p-5">
            <h2 className="font-display text-xl text-ink">Saved delivery addresses</h2>
            <p className="mt-1 text-sm text-ink/65">
              Manage up to five addresses and their default status.
            </p>
            <Link
              to="/account/addresses"
              className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-forest px-4 font-semibold text-forest"
            >
              Manage addresses
            </Link>
          </section>
          <form className="space-y-3" onSubmit={saveProfile}>
            <h2 className="font-display text-xl text-ink">Profile details</h2>
            <FormField
              id="profile-name"
              label="Full name"
              autoComplete="name"
              value={profileForm.values.name}
              error={profileForm.errors.name}
              onBlur={() => profileForm.blur('name')}
              onChange={(event) => {
                setProfileMessage('');
                profileForm.change('name', event.target.value);
              }}
            />
            <FormField
              id="profile-mobile"
              label="Mobile number"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={profileForm.values.mobile}
              error={profileForm.errors.mobile}
              onBlur={() => profileForm.blur('mobile')}
              onChange={(event) => {
                setProfileMessage('');
                profileForm.change('mobile', event.target.value);
              }}
            />
            <AuthStatus>{profileMessage}</AuthStatus>
            <AuthSubmitButton
              className="button-secondary w-full"
              loading={updateResult.isLoading}
              loadingLabel="Saving…"
            >
              Save profile
            </AuthSubmitButton>
          </form>
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck aria-hidden="true" className="size-5 text-forest" />
              <h2 className="font-display text-xl text-ink">Sign-in security</h2>
            </div>
            <p className="text-xs leading-5 text-ink/60">
              The profile API does not disclose linked sign-in methods. The backend checks each
              security action and may reject an action that does not apply to your account.
            </p>
            <PasswordAction
              operation="change_password"
              title="Change password"
              description="Verify your current password, then choose a new one."
            />
            {googlePasswordReady ? (
              <PasswordAction
                operation="set_password"
                title="Set a password"
                description="Choose a password for your account."
                setPassword
                skipReauth
              />
            ) : (
              <section className="rounded-xl border border-line p-4 sm:p-5">
                <h3 className="font-semibold text-ink">Set a password for a Google account</h3>
                <p className="mt-1 text-sm text-ink/65">
                  Verify the linked Google identity first. The backend will reject this action if a
                  password is already set.
                </p>
                <GoogleSignInButton
                  mode="reauth"
                  operation="set_password"
                  onSignedIn={() => setGooglePasswordReady(true)}
                  onVerification={() => {}}
                />
              </section>
            )}
            <section className="rounded-xl border border-line p-4 sm:p-5">
              <h3 className="font-semibold text-ink">Link a Google account</h3>
              {!linkReady ? (
                <form className="mt-3 space-y-3" onSubmit={beginLink}>
                  <PasswordField
                    id="link-current-password"
                    label="Current password"
                    autoComplete="current-password"
                    value={linkForm.values.password}
                    error={linkForm.errors.password}
                    onBlur={() => linkForm.blur('password')}
                    onChange={(event) => {
                      setSecurityError('');
                      linkForm.change('password', event.target.value);
                    }}
                  />
                  <AuthSubmitButton
                    className="button-secondary w-full"
                    loading={reauthResult.isLoading}
                    loadingLabel="Verifying…"
                  >
                    Verify account to link Google
                  </AuthSubmitButton>
                </form>
              ) : (
                <GoogleSignInButton
                  mode="link"
                  onSignedIn={() => navigate('/', { replace: true })}
                  onVerification={() => {}}
                />
              )}
              <AuthError>{securityError}</AuthError>
            </section>
            <form className="rounded-xl border border-line p-4 sm:p-5" onSubmit={confirmUnlink}>
              <h3 className="font-semibold text-ink">Unlink Google</h3>
              <p className="mt-1 text-sm text-ink/65">
                The backend requires a password recheck and another usable sign-in method.
              </p>
              <div className="mt-3">
                <PasswordField
                  id="unlink-password"
                  label="Current password"
                  autoComplete="current-password"
                  value={unlinkForm.values.password}
                  error={unlinkForm.errors.password}
                  onBlur={() => unlinkForm.blur('password')}
                  onChange={(event) => {
                    setSecurityError('');
                    unlinkForm.change('password', event.target.value);
                  }}
                />
              </div>
              <AuthSubmitButton
                className="button-secondary mt-3 w-full"
                loading={reauthResult.isLoading || unlinkResult.isLoading}
                loadingLabel={unlinkResult.isLoading ? 'Unlinking…' : 'Verifying…'}
              >
                Verify and unlink Google
              </AuthSubmitButton>
            </form>
            <AuthError>{securityError}</AuthError>
          </section>
          <section className="space-y-3 border-t border-line pt-5">
            <button
              className="button-primary w-full"
              type="button"
              onClick={() => signOut(false)}
              disabled={logoutState.isLoading || logoutAllState.isLoading}
            >
              <LogOut aria-hidden="true" className="size-4" /> Sign out
            </button>
            <button
              className="button-secondary w-full"
              type="button"
              onClick={() => signOut(true)}
              disabled={logoutState.isLoading || logoutAllState.isLoading}
            >
              {logoutAllState.isLoading ? 'Signing out everywhere…' : 'Sign out everywhere'}
            </button>
          </section>
        </div>
      )}
    </AuthLayout>
  );
}
