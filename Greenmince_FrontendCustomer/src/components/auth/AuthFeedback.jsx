import { useState } from 'react';
import { Check, Circle, Eye, EyeOff } from 'lucide-react';
import { getPasswordRequirements } from '../../features/auth/passwordPolicy.js';

export function AuthError({ children, id = 'auth-error' }) {
  if (!children) return null;
  return (
    <p
      id={id}
      role="alert"
      className="rounded-lg border border-error/20 bg-error/5 px-3 py-2 text-sm text-error"
    >
      {children}
    </p>
  );
}

export function AuthStatus({ children }) {
  return (
    <p role="status" aria-live="polite" className="text-sm text-ink/70">
      {children}
    </p>
  );
}

export function FormField({ id, label, error, ...props }) {
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={Boolean(error)}
        aria-describedby={errorId}
        className="min-h-12 w-full rounded-lg border border-line bg-white px-3.5 py-2.5 text-ink placeholder:text-ink/45 focus-visible:outline-forest"
        {...props}
      />
      {error && (
        <p id={errorId} className="text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function PasswordField({
  id,
  label,
  value,
  onChange,
  onBlur,
  autoComplete,
  error,
  describedBy,
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          onBlur={onBlur}
          autoComplete={autoComplete}
          required
          aria-invalid={Boolean(error)}
          aria-describedby={
            [describedBy, error ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined
          }
          className="min-h-12 w-full rounded-lg border border-line bg-white px-3.5 py-2.5 pr-14 text-ink focus-visible:outline-forest"
        />
        <button
          type="button"
          className="absolute inset-y-0 right-0 grid size-12 place-items-center rounded-md text-forest hover:bg-sage focus-visible:outline-forest"
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="size-5" />
          ) : (
            <Eye aria-hidden="true" className="size-5" />
          )}
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} className="text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function PasswordRequirements({ password, id }) {
  const requirements = getPasswordRequirements(password);
  return (
    <ul id={id} aria-label="Password requirements" className="grid gap-1.5 text-xs sm:grid-cols-2">
      {requirements.map(({ key, label, met }) => (
        <li key={key} className={`flex items-center gap-2 ${met ? 'text-forest' : 'text-ink/60'}`}>
          {met ? (
            <Check aria-hidden="true" className="size-4 shrink-0" />
          ) : (
            <Circle aria-hidden="true" className="size-3 shrink-0" />
          )}
          <span>{label}</span>
        </li>
      ))}
    </ul>
  );
}
