import { useState } from 'react';
import { getFieldError, getFormErrors } from './authForms.js';

export function useValidatedForm(schema, initialValues) {
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState({});

  function change(field, value) {
    const next = { ...values, [field]: value };
    setValues(next);
    if (touched[field] || Object.values(touched).some(Boolean)) {
      const fields = Object.keys(touched).filter((name) => touched[name]);
      setErrors((current) => ({
        ...current,
        ...Object.fromEntries(fields.map((name) => [name, getFieldError(schema, next, name)])),
      }));
    }
  }

  function blur(field) {
    setTouched((current) => ({ ...current, [field]: true }));
    setErrors((current) => ({ ...current, [field]: getFieldError(schema, values, field) }));
  }

  function validate(formElement) {
    const result = schema.safeParse(values);
    setTouched(Object.fromEntries(Object.keys(values).map((field) => [field, true])));
    const nextErrors = getFormErrors(schema, values);
    setErrors(nextErrors);
    if (!result.success) {
      window.setTimeout(() => {
        (formElement ?? document).querySelector('[aria-invalid="true"]')?.focus();
      }, 0);
      return undefined;
    }
    return result.data;
  }

  function clear() {
    setValues(initialValues);
    setErrors({});
    setTouched({});
  }

  return { values, errors, change, blur, validate, clear, setValues };
}
