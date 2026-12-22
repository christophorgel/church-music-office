/**
 * /src/core/password-check.js
 *
 * The check a form runs on a new password before sending it. The shortest length is not written
 * here: the server sets it (PASSWORD_MIN_LENGTH in api/env-loader.php) and writes it into the
 * form, and the form hands over what it finds there.
 */

/**
 * null when the new password may be sent, otherwise the message to show.
 * rawMinLength is the value as read from the form (a data attribute, so usually a string). If it
 * is not a positive whole number the password is refused: a page that lost the number must not
 * end up with no check at all.
 */
export function checkNewPassword(newPassword, confirmPassword, rawMinLength) {
  const minLength = typeof rawMinLength === 'string' ? Number(rawMinLength) : rawMinLength;
  if (!Number.isInteger(minLength) || minLength < 1) {
    return 'Could not check the password. Please reload the page and try again.';
  }
  if (newPassword.length < minLength) return `Password must be at least ${minLength} characters.`;
  if (newPassword !== confirmPassword) return 'Passwords do not match.';
  return null;
}
