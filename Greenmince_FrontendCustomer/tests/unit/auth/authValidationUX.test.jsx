import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  FormField,
  PasswordField,
  PasswordRequirements,
} from '../../../src/components/auth/AuthFeedback.jsx';
import {
  loginFormSchema,
  registrationFormSchema,
  reauthenticationFormSchema,
  resetFormSchema,
} from '../../../src/features/auth/authForms.js';
import {
  getPasswordRequirements,
  isCustomerNewPasswordValid,
} from '../../../src/features/auth/passwordPolicy.js';
import { useValidatedForm } from '../../../src/features/auth/useValidatedForm.js';

function LoginValidationHarness() {
  const form = useValidatedForm(loginFormSchema, { email: '', password: '' });
  function submit(event) {
    event.preventDefault();
    form.validate(event.currentTarget);
  }
  return (
    <form onSubmit={submit} noValidate>
      <FormField
        id="email"
        label="Email address"
        value={form.values.email}
        error={form.errors.email}
        onBlur={() => form.blur('email')}
        onChange={(event) => form.change('email', event.target.value)}
      />
      <PasswordField
        id="password"
        label="Password"
        value={form.values.password}
        error={form.errors.password}
        onBlur={() => form.blur('password')}
        onChange={(event) => form.change('password', event.target.value)}
        autoComplete="current-password"
      />
      <button type="submit">Sign in</button>
    </form>
  );
}

describe('authentication validation and password controls', () => {
  it('does not show empty-form errors before interaction and uses friendly submit errors', async () => {
    render(<LoginValidationHarness />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Please enter your email address.')).toBeInTheDocument();
    expect(screen.getByText('Please enter your password.')).toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('Email address')),
    );
    expect(document.body.textContent).not.toContain('Too small: expected string');
  });

  it('updates a touched email error as the customer corrects the field', () => {
    render(<LoginValidationHarness />);
    const email = screen.getByLabelText('Email address');
    fireEvent.change(email, { target: { value: 'not-an-email' } });
    fireEvent.blur(email);
    expect(screen.getByText('Please enter a valid email address.')).toBeInTheDocument();
    fireEvent.change(email, { target: { value: 'customer@example.test' } });
    expect(screen.queryByText('Please enter a valid email address.')).not.toBeInTheDocument();
  });

  it('shows independent eye controls and does not submit when visibility is toggled', () => {
    const submit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <PasswordField id="first" label="Password" value="one" onChange={() => {}} />
        <PasswordField id="second" label="Confirm password" value="two" onChange={() => {}} />
        <button type="submit">Submit</button>
      </form>,
    );
    const [showFirst, showSecond] = screen.getAllByRole('button', { name: 'Show password' });
    fireEvent.click(showFirst);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeInTheDocument();
    expect(showSecond).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('enforces the 72-byte password cap while showing friendly guidance', () => {
    const result = registrationFormSchema.safeParse({
      name: 'Customer Name',
      email: 'customer@example.test',
      mobile: '9876543210',
      password: `${'a'.repeat(14)}${'💚'.repeat(15)}`,
      confirmPassword: `${'a'.repeat(14)}${'💚'.repeat(15)}`,
    });
    expect(result.success).toBe(false);
    expect(result.error.issues.some((issue) => issue.message.includes('UTF-8'))).toBe(false);
    expect(result.error.issues.some((issue) => issue.message.includes('too long'))).toBe(true);
  });

  it('matches backend customer policy for Unicode categories, code points, and UTF-8 bytes', () => {
    const cases = [
      ['Aa1!bcde', true],
      ['Aa1!bcd', false],
      ['aa1!bcde', false],
      ['AA1!BCDE', false],
      ['Aa!!bcde', false],
      ['Aa1 bcde', false],
      ['Äß١€abc1', true],
      [`Aa1!${'é'.repeat(34)}`, true],
      [`Aa1!${'é'.repeat(34)}a`, false],
    ];
    for (const [password, expected] of cases) {
      expect(isCustomerNewPasswordValid(password), password).toBe(expected);
      expect(
        registrationFormSchema.safeParse({
          name: 'Customer Name',
          email: 'customer@example.test',
          mobile: '9876543210',
          password,
          confirmPassword: password,
        }).success,
      ).toBe(expected);
    }
    expect(
      loginFormSchema.safeParse({ email: 'customer@example.test', password: 'old' }).success,
    ).toBe(true);
    expect(reauthenticationFormSchema.safeParse({ password: 'old' }).success).toBe(true);
    expect(
      resetFormSchema.safeParse({ password: 'Aa1!bcde', confirmPassword: 'Aa1!bcde' }).success,
    ).toBe(true);
  });

  it('shows neutral requirements initially and updates each indicator without a strength score', () => {
    const neutral = getPasswordRequirements('');
    expect(neutral).toHaveLength(5);
    expect(neutral.every((requirement) => !requirement.met)).toBe(true);
    const mixed = getPasswordRequirements('Aa1!');
    expect(mixed.map(({ met }) => met)).toEqual([false, true, true, true, true]);
    const { rerender } = render(<PasswordRequirements id="requirements" password="" />);
    expect(screen.getByLabelText('Password requirements')).toBeInTheDocument();
    expect(screen.getByText('At least 8 characters').parentElement).toHaveClass('text-ink/60');
    rerender(<PasswordRequirements id="requirements" password="Aa1!bcde" />);
    expect(screen.getByText('At least 8 characters').parentElement).toHaveClass('text-forest');
    expect(screen.queryByText(/strength/i)).not.toBeInTheDocument();
  });
});
