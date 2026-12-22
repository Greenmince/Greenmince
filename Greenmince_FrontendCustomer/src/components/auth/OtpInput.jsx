import { useEffect, useRef, useState } from 'react';

const OTP_LENGTH = 6;

function digitsOnly(value) {
  return value.replace(/[^0-9]/g, '').slice(0, OTP_LENGTH);
}

function slotsFrom(value) {
  return Array.from({ length: OTP_LENGTH }, (_, index) => value[index] ?? '');
}

export default function OtpInput({
  value,
  onChange,
  disabled = false,
  error = '',
  id = 'verification-code',
}) {
  const inputs = useRef([]);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const lastEmittedValue = useRef(value);
  const [digits, setDigits] = useState(() => slotsFrom(value));
  const errorId = error ? `${id}-error` : undefined;

  useEffect(() => {
    if (value !== lastEmittedValue.current) {
      setDigits(slotsFrom(value));
      lastEmittedValue.current = value;
    }
  }, [value]);

  function commit(nextDigits) {
    const nextValue = nextDigits.join('');
    setDigits(nextDigits);
    lastEmittedValue.current = nextValue;
    onChange(nextValue);
  }

  function updateDigit(index, rawValue) {
    const next = digitsOnly(rawValue);
    if (!next) {
      const updated = [...digits];
      updated[index] = '';
      commit(updated);
      return;
    }
    if (next.length > 1) {
      const updated = [...digits];
      next.split('').forEach((digit, offset) => {
        if (index + offset < OTP_LENGTH) updated[index + offset] = digit;
      });
      commit(updated);
      inputs.current[Math.min(index + next.length, OTP_LENGTH - 1)]?.focus();
      return;
    }
    const updated = [...digits];
    updated[index] = next;
    commit(updated);
    if (index < OTP_LENGTH - 1) inputs.current[index + 1]?.focus();
  }

  function handleKeyDown(event, index) {
    if (event.key === 'Backspace') {
      event.preventDefault();
      if (digits[index]) {
        const updated = [...digits];
        updated[index] = '';
        commit(updated);
      } else if (index > 0) {
        const updated = [...digits];
        updated[index - 1] = '';
        commit(updated);
        inputs.current[index - 1]?.focus();
      }
    } else if (event.key === 'Delete') {
      event.preventDefault();
      const updated = [...digits];
      updated[index] = '';
      commit(updated);
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      inputs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault();
      inputs.current[index + 1]?.focus();
    }
  }

  function handlePaste(event, index) {
    event.preventDefault();
    const pasted = digitsOnly(event.clipboardData.getData('text'));
    if (!pasted) return;
    const startIndex = pasted.length === OTP_LENGTH ? 0 : index;
    const updated = [...digits];
    pasted.split('').forEach((digit, offset) => {
      if (startIndex + offset < OTP_LENGTH) updated[startIndex + offset] = digit;
    });
    commit(updated);
    inputs.current[Math.min(startIndex + pasted.length, OTP_LENGTH - 1)]?.focus();
  }

  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <legend className="text-sm font-semibold text-ink">Verification code</legend>
      <div
        className="flex w-full max-w-[24rem] gap-1.5 sm:gap-2"
        role="group"
        aria-label="6-digit verification code"
      >
        {digits.map((digit, index) => {
          const focused = focusedIndex === index;
          return (
            <input
              key={index}
              ref={(element) => {
                inputs.current[index] = element;
              }}
              id={`${id}-${index + 1}`}
              aria-label={`Verification code digit ${index + 1} of ${OTP_LENGTH}`}
              aria-invalid={Boolean(error)}
              aria-describedby={errorId}
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              inputMode="numeric"
              pattern="[0-9]*"
              type="text"
              maxLength={OTP_LENGTH}
              value={digit}
              disabled={disabled}
              onChange={(event) => updateDigit(index, event.target.value)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              onPaste={(event) => handlePaste(event, index)}
              onFocus={() => setFocusedIndex(index)}
              onBlur={() => setFocusedIndex(-1)}
              className={`h-14 min-w-0 flex-1 rounded-lg border bg-soft-white text-center font-sans text-xl font-semibold text-ink outline-none transition-colors focus-visible:ring-2 focus-visible:ring-forest/35 motion-reduce:transition-none sm:h-[3.75rem] sm:text-2xl ${error ? 'border-error text-error' : focused ? 'border-forest' : digit ? 'border-forest/45 bg-sage/50' : 'border-line'} disabled:cursor-not-allowed disabled:bg-sage/50 disabled:text-ink/45`}
            />
          );
        })}
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
