import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import OtpInput from '../../../src/components/auth/OtpInput.jsx';

function Harness({ disabled = false, error = '' }) {
  const [value, setValue] = useState('');
  return (
    <>
      <OtpInput value={value} onChange={setValue} disabled={disabled} error={error} />
      <output aria-label="OTP value">{value}</output>
      <button type="button">Submit code</button>
    </>
  );
}

const digit = (index) =>
  screen.getByRole('textbox', { name: `Verification code digit ${index} of 6` });
const value = () => screen.getByLabelText('OTP value').textContent;

describe('reusable customer OTP input', () => {
  it('renders six labeled, mobile-friendly empty text slots', () => {
    render(<Harness />);
    expect(screen.getAllByRole('textbox')).toHaveLength(6);
    expect(digit(1)).toHaveAttribute('inputmode', 'numeric');
    expect(digit(1)).toHaveAttribute('autocomplete', 'one-time-code');
    expect(digit(2)).toHaveAttribute('autocomplete', 'off');
    expect(value()).toBe('');
  });

  it('advances between digits and preserves leading zeroes as a string', () => {
    render(<Harness />);
    fireEvent.change(digit(1), { target: { value: '0' } });
    fireEvent.change(digit(2), { target: { value: '0' } });
    fireEvent.change(digit(3), { target: { value: '1' } });
    fireEvent.change(digit(4), { target: { value: '2' } });
    fireEvent.change(digit(5), { target: { value: '3' } });
    fireEvent.change(digit(6), { target: { value: '4' } });
    expect(value()).toBe('001234');
    expect(document.activeElement).toBe(digit(6));
  });

  it('supports deletion, arrow navigation and replacing a middle digit', () => {
    render(<Harness />);
    fireEvent.paste(digit(1), { clipboardData: { getData: () => '123456' } });
    fireEvent.change(digit(3), { target: { value: '9' } });
    expect(value()).toBe('129456');
    fireEvent.keyDown(digit(4), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(digit(3));
    fireEvent.keyDown(digit(3), { key: 'Backspace' });
    expect(value()).toBe('12456');
    fireEvent.change(digit(3), { target: { value: '9' } });
    fireEvent.keyDown(digit(3), { key: 'Delete' });
    expect(value()).toBe('12456');
  });

  it('pastes complete or partial codes and filters non-ASCII digits', () => {
    render(<Harness />);
    fireEvent.paste(digit(4), { clipboardData: { getData: () => ' 001234 ' } });
    expect(value()).toBe('001234');
    fireEvent.paste(digit(2), { clipboardData: { getData: () => '7x8-9' } });
    expect(value()).toBe('078934');
    fireEvent.change(digit(1), { target: { value: 'x' } });
    expect(value()).toBe('78934');
  });

  it('exposes group errors accessibly and disables every slot while verifying', () => {
    render(<Harness disabled error="Incorrect verification code. Please try again." />);
    expect(screen.getByRole('alert')).toHaveTextContent('Incorrect verification code.');
    for (let index = 1; index <= 6; index += 1) {
      expect(digit(index)).toBeDisabled();
      expect(digit(index)).toHaveAttribute('aria-invalid', 'true');
      expect(digit(index)).toHaveAttribute('aria-describedby', 'verification-code-error');
    }
  });
});
