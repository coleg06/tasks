/** Named IANA timezones and their supported aliases; numeric offsets are not preferences. */
export function validTimeZone(value: string): boolean {
  if (!value || value.length > 100 || /^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
