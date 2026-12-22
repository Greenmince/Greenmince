import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import AuthSubmitButton from '../../../src/components/auth/AuthSubmitButton.jsx';

describe('authentication submit button', () => {
  it('is enabled with its normal label while idle', () => {
    render(<AuthSubmitButton>Sign in</AuthSubmitButton>);

    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('shows progress and prevents repeat activation while pending', () => {
    render(
      <AuthSubmitButton loading loadingLabel="Signing in…">
        Sign in
      </AuthSubmitButton>,
    );

    const button = screen.getByRole('button', { name: 'Signing in…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('type', 'submit');
  });

  it('stays disabled when a separate form restriction applies', () => {
    render(
      <AuthSubmitButton disabled loadingLabel="Submitting…">
        Continue
      </AuthSubmitButton>,
    );

    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
});
