const EMAIL_MAX_LENGTH = 254;
const INDIAN_MOBILE_PATTERN = /^[6-9]\d{9}$/;

export function normalizeEmail(email) {
  if (typeof email !== 'string') throw new TypeError('Email must be a string.');
  const normalized = email.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > EMAIL_MAX_LENGTH) {
    throw new RangeError('Email length is invalid.');
  }
  return normalized;
}

export function normalizeIndianMobile(mobile) {
  if (typeof mobile !== 'string') throw new TypeError('Mobile number must be a string.');
  const compact = mobile.trim().replace(/[\s()-]/g, '');
  let nationalNumber = compact;

  if (compact.startsWith('+91')) nationalNumber = compact.slice(3);
  else if (compact.startsWith('0091')) nationalNumber = compact.slice(4);
  else if (compact.startsWith('91') && compact.length === 12) nationalNumber = compact.slice(2);
  else if (compact.startsWith('0') && compact.length === 11) nationalNumber = compact.slice(1);

  if (!INDIAN_MOBILE_PATTERN.test(nationalNumber)) {
    throw new RangeError('Invalid Indian mobile number.');
  }

  return `+91${nationalNumber}`;
}

export function isValidName(name) {
  return (
    typeof name === 'string' &&
    Array.from(name.trim()).length >= 2 &&
    Array.from(name.trim()).length <= 100 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(name)
  );
}
