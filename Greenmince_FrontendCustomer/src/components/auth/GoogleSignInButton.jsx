import { useEffect, useRef, useState } from 'react';
import { googleClientId } from '../../config/env.js';
import {
  useAuthenticateGoogleMutation,
  useStartGoogleLinkChallengeMutation,
  useStartGoogleReauthenticationMutation,
  useStartGoogleChallengeMutation,
  useLinkGoogleAccountMutation,
  useVerifyGoogleReauthenticationMutation,
} from '../../redux/api/authApi.js';
import { googleAuthErrorMessage } from '../../features/auth/authForms.js';
import { AuthError, AuthStatus } from './AuthFeedback.jsx';

let sdkPromise;
function loadGoogleIdentityServices() {
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-google-identity="true"]');
    const script = existing ?? document.createElement('script');
    const onLoad = () => {
      if (window.google?.accounts?.id) resolve(window.google.accounts.id);
      else {
        script.remove();
        reject(new Error('Google sign-in could not be loaded.'));
      }
    };
    const onError = () => {
      script.remove();
      reject(new Error('Google sign-in could not be loaded.'));
    };
    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });
    if (!existing) {
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.dataset.googleIdentity = 'true';
      document.head.append(script);
    }
  }).catch((error) => {
    sdkPromise = undefined;
    throw error;
  });
  return sdkPromise;
}

export default function GoogleSignInButton({
  onVerification,
  onSignedIn,
  mode = 'signin',
  operation,
  authRevision = 0,
  clearErrorSignal = 0,
  cancelSignal = 0,
  onBusyChange,
  onOperationStart,
}) {
  const buttonRef = useRef(null);
  const submitted = useRef(false);
  const callbacks = useRef({
    onVerification,
    onSignedIn,
    authRevision,
    clearErrorSignal,
    onBusyChange,
    onOperationStart,
  });
  const activeRequest = useRef(null);
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState(googleClientId ? 'Loading Google sign-in…' : '');
  const [error, setError] = useState({
    revision: clearErrorSignal,
    message: googleClientId
      ? ''
      : 'Google sign-in is unavailable because its public client ID is missing or invalid. Email and password sign-in still work.',
  });
  const [startChallenge] = useStartGoogleChallengeMutation();
  const [authenticate, authentication] = useAuthenticateGoogleMutation();
  const [startReauthentication] = useStartGoogleReauthenticationMutation();
  const [verifyReauthentication, reauthentication] = useVerifyGoogleReauthenticationMutation();
  const [startLinkChallenge] = useStartGoogleLinkChallengeMutation();
  const [linkGoogle, linking] = useLinkGoogleAccountMutation();

  useEffect(() => {
    callbacks.current = {
      onVerification,
      onSignedIn,
      authRevision,
      clearErrorSignal,
      onBusyChange,
      onOperationStart,
    };
  }, [authRevision, clearErrorSignal, onBusyChange, onOperationStart, onSignedIn, onVerification]);

  const visibleError = error.revision === clearErrorSignal ? error.message : '';
  const setCurrentError = (message) =>
    setError({ message, revision: callbacks.current.clearErrorSignal });

  useEffect(() => {
    let active = true;
    let idClient;
    if (!googleClientId) return undefined;

    async function initialize() {
      try {
        const identity = await loadGoogleIdentityServices();
        const challenge =
          mode === 'signin'
            ? await startChallenge().unwrap()
            : mode === 'reauth'
              ? await startReauthentication({ operation }).unwrap()
              : await startLinkChallenge().unwrap();
        if (!active) return;
        idClient = identity;
        identity.initialize({
          client_id: googleClientId,
          nonce: challenge.nonce,
          auto_select: false,
          callback: async (response) => {
            if (!active || submitted.current || !response?.credential) return;
            const startedAtRevision =
              callbacks.current.onOperationStart?.() ?? callbacks.current.authRevision;
            callbacks.current.authRevision = startedAtRevision;
            submitted.current = true;
            callbacks.current.onBusyChange?.(true);
            setCurrentError('');
            setStatus('Checking your Google sign-in…');
            try {
              const request =
                mode === 'signin'
                  ? authenticate({
                      challengeId: challenge.challengeId,
                      idToken: response.credential,
                    })
                  : mode === 'reauth'
                    ? verifyReauthentication({
                        challengeId: challenge.challengeId,
                        idToken: response.credential,
                      })
                    : linkGoogle({
                        challengeId: challenge.challengeId,
                        idToken: response.credential,
                      });
              activeRequest.current = request;
              const result = await request.unwrap();
              if (!active || callbacks.current.authRevision !== startedAtRevision) return;
              if (mode === 'signin' && result.verificationRequired) {
                callbacks.current.onVerification({
                  type: 'google-email',
                  challengeId: result.verificationChallengeId,
                  expiresAt: result.expiresAt,
                });
              } else {
                callbacks.current.onSignedIn(result);
              }
            } catch (requestError) {
              if (!active) return;
              if (callbacks.current.authRevision === startedAtRevision) {
                setCurrentError(googleAuthErrorMessage(requestError, mode));
              }
              if (mode === 'signin' && requestError?.code === 'ACCOUNT_LINK_REQUIRED') {
                setRetry((value) => value + 1);
              }
              setStatus('');
              submitted.current = false;
            } finally {
              activeRequest.current = null;
              if (active) callbacks.current.onBusyChange?.(false);
            }
          },
        });
        if (!active || !buttonRef.current) return;
        buttonRef.current.replaceChildren();
        identity.renderButton(buttonRef.current, {
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'continue_with',
          width: Math.min(360, Math.max(260, buttonRef.current.clientWidth || 320)),
        });
        callbacks.current.onBusyChange?.(false);
        setStatus('');
      } catch {
        if (active) {
          setStatus('');
          setCurrentError(
            'Google sign-in could not be initialized. You can still use email and password, or retry Google sign-in.',
          );
        }
      }
    }
    void initialize();
    return () => {
      active = false;
      activeRequest.current?.abort?.();
      activeRequest.current = null;
      callbacks.current.onBusyChange?.(false);
      idClient?.cancel?.();
    };
  }, [
    authenticate,
    linkGoogle,
    mode,
    operation,
    startChallenge,
    startLinkChallenge,
    startReauthentication,
    verifyReauthentication,
    retry,
    cancelSignal,
  ]);

  return (
    <div className="space-y-2">
      <div ref={buttonRef} className="flex min-h-11 justify-center" aria-label="Google sign-in" />
      {status && (
        <AuthStatus>
          {authentication.isLoading || reauthentication.isLoading || linking.isLoading
            ? 'Checking your Google sign-in…'
            : status}
        </AuthStatus>
      )}
      <AuthError>{visibleError}</AuthError>
      {visibleError && googleClientId && (
        <button
          type="button"
          className="text-sm font-semibold text-forest underline"
          onClick={() => {
            sdkPromise = undefined;
            setCurrentError('');
            setStatus('Retrying Google sign-in…');
            submitted.current = false;
            setRetry((value) => value + 1);
          }}
        >
          Retry Google sign-in
        </button>
      )}
    </div>
  );
}
