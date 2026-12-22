import { useState } from 'react';
import {
  useGetAdminProfileQuery,
  useUpdateAdminProfileMutation,
} from '../features/auth/profileApi.js';
import { AccountSecurity } from '../features/auth/AuthForm.jsx';
import { Field } from '../components/common/Field.jsx';
import { Button } from '../components/common/Button.jsx';
import { Notice } from '../components/common/Notice.jsx';

export function AccountPage() {
  const { data: user, isLoading, error } = useGetAdminProfileQuery();
  const [update, { isLoading: saving, error: saveError }] = useUpdateAdminProfileMutation();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  if (isLoading)
    return (
      <div className="loading" role="status">
        Loading administrator profile…
      </div>
    );
  if (error || !user)
    return (
      <div className="empty-state">
        <h1>Profile unavailable</h1>
        <p>Please refresh or sign in again.</p>
      </div>
    );
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SETTINGS</p>
          <h1>Administrator account</h1>
          <p className="muted">Manage your profile and sign-in security.</p>
        </div>
      </div>
      <section className="panel">
        <h2>Profile</h2>
        <dl className="profile-details">
          <div>
            <dt>Email address</dt>
            <dd>{user.email}</dd>
          </div>
        </dl>
        <form
          className="profile-form"
          onSubmit={async (event) => {
            event.preventDefault();
            setMessage('');
            try {
              await update({ name }).unwrap();
              setMessage('Profile updated.');
              setName('');
            } catch {
              setMessage('Profile could not be updated.');
            }
          }}
        >
          <Field
            id="profile-name"
            label="Display name"
            value={name || user.name || ''}
            onChange={(event) => setName(event.target.value)}
          />
          <Notice>{saveError && 'Profile could not be updated.'}</Notice>
          <Notice tone="success">{message}</Notice>
          <Button disabled={saving || !name.trim()}>Save profile</Button>
        </form>
      </section>
      <section className="panel security-panel">
        <div>
          <h2>Sign-in security</h2>
          <p>Changing your password ends active administrator sessions.</p>
        </div>
        <AccountSecurity />
      </section>
    </>
  );
}
