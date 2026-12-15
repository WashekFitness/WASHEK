export const MINIMUM_SIGNUP_AGE = 13;
export const MAXIMUM_VALID_AGE = 120;

export function getTodayLocalIsoDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseStrictDob(rawDob, now = new Date()) {
  if (rawDob === undefined || rawDob === null) return null;
  const trimmed = String(rawDob).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  const curDay = now.getDate();
  if (
    year > curYear ||
    (year === curYear && (month > curMonth || (month === curMonth && day > curDay)))
  ) {
    return null;
  }

  let age = curYear - year;
  if (curMonth < month || (curMonth === month && curDay < day)) {
    age -= 1;
  }
  return { dob: trimmed, year, month, day, age };
}

export function evaluateSignupDob(rawDob, now = new Date()) {
  const trimmed = rawDob === undefined || rawDob === null ? '' : String(rawDob).trim();
  if (!trimmed) {
    return {
      status: 'empty',
      message: 'Please enter your birthday to verify you are at least 13 years old.',
    };
  }

  const parsed = parseStrictDob(trimmed, now);
  if (!parsed || parsed.age > MAXIMUM_VALID_AGE) {
    return {
      status: 'invalid',
      message: 'Please enter a valid birthday.',
    };
  }

  if (parsed.age < MINIMUM_SIGNUP_AGE) {
    return {
      status: 'underage',
      age: parsed.age,
      birthYear: parsed.year,
      dob: parsed.dob,
      message: 'You must be at least 13 years old to create a WASHEK account.',
    };
  }

  return {
    status: 'valid',
    age: parsed.age,
    birthYear: parsed.year,
    dob: parsed.dob,
    message: '',
  };
}
