import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export function PasswordField({ label, ...props }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="password-field">
      <label className="field" htmlFor={props.id}>
        <span>{label}</span>
        <input {...props} type={visible ? 'text' : 'password'} />
      </label>
      <button
        type="button"
        className="visibility"
        aria-label={visible ? 'Hide password' : 'Show password'}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}
