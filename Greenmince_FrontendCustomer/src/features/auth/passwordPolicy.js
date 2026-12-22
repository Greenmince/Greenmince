const uppercasePattern = /\p{Lu}/u;
const lowercasePattern = /\p{Ll}/u;
const numberPattern = /\p{Nd}/u;
const specialPattern = /[\p{P}\p{S}]/u;

export function getPasswordRequirements(password = '') {
  const value = typeof password === 'string' ? password : '';
  return [
    { key: 'length', label: 'At least 8 characters', met: Array.from(value).length >= 8 },
    { key: 'uppercase', label: 'One uppercase letter', met: uppercasePattern.test(value) },
    { key: 'lowercase', label: 'One lowercase letter', met: lowercasePattern.test(value) },
    { key: 'number', label: 'One number', met: numberPattern.test(value) },
    { key: 'special', label: 'One special character', met: specialPattern.test(value) },
  ];
}

export function getPasswordPolicyFailure(password) {
  if (typeof password !== 'string') return 'Please enter a password.';
  if (new TextEncoder().encode(password).length > 72) {
    return 'Your password is too long. Please use a shorter password.';
  }
  if (!getPasswordRequirements(password).every((requirement) => requirement.met)) {
    return 'Your password does not meet the requirements shown.';
  }
  return undefined;
}

export function isCustomerNewPasswordValid(password) {
  return getPasswordPolicyFailure(password) === undefined;
}
