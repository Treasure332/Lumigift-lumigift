/**
 * Normalizes a phone number to E.164 format.
 * Supports Nigerian numbers in the following formats:
 *   - +2348012345678  (already E.164)
 *   - 2348012345678   (international without +)
 *   - 08012345678     (local with leading 0)
 *   - 8012345678      (local without leading 0)
 *
 * Only Nigerian numbers are accepted. Non-Nigerian numbers, numbers that are
 * too short or too long, and numbers with an invalid Nigerian network prefix
 * are rejected (return `null`).
 *
 * The function is idempotent: passing an already-normalised E.164 Nigerian
 * number returns the same value.
 *
 * @param raw - The raw phone number string in any supported format.
 * @returns The E.164-formatted phone number (e.g. `"+2348012345678"`),
 *   or `null` if the input cannot be normalized to a valid E.164 string.
 */
export function normalizePhone(raw: string): string | null {
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  // Reject inputs containing characters other than digits, spaces, hyphens,
  // parentheses and a single leading "+".
  if (!/^\+?[\d\s\-()]+$/.test(trimmed)) return null;

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 0) return null;

  let subscriber: string;

  if (digits.startsWith("234")) {
    // 2348012345678 or +2348012345678 → subscriber = 8012345678
    subscriber = digits.slice(3);
  } else if (digits.startsWith("0")) {
    // 08012345678 → subscriber = 8012345678
    subscriber = digits.slice(1);
  } else {
    // 8012345678 → subscriber = 8012345678
    subscriber = digits;
  }

  // Nigerian subscriber numbers are exactly 10 digits and start with 7, 8 or 9.
  if (subscriber.length !== 10) return null;
  if (!/^[789]\d{9}$/.test(subscriber)) return null;

  const e164 = `+234${subscriber}`;

  // Final sanity check: E.164 is + followed by 10–15 digits, first digit non-zero
  if (!/^\+[1-9]\d{9,14}$/.test(e164)) return null;

  return e164;
}

/**
 * Masks an E.164 phone number for display on the invitation claim page.
 * Only the last four digits are revealed; the rest is replaced with bullets so
 * the page can show "we sent a code to +234•••••1234" without exposing the
 * full number to anyone holding the claim link.
 *
 * @param phone - E.164-formatted phone number.
 * @returns The masked display string (e.g. `+234•••••1234`), or an empty string
 *   if the input is empty.
 */
export function maskPhone(phone: string): string {
  if (phone.length < 5) return "•".repeat(Math.max(phone.length, 0));
  return `${"•".repeat(phone.length - 4)}${phone.slice(-4)}`;
}

/**
 * Validates and normalises a phone number, returning a discriminated result
 * suitable for building a `400` response.
 *
 * @param raw - The raw phone number string in any supported format.
 * @returns `{ ok: true, phone }` with the E.164 number, or
 *   `{ ok: false, error }` with a clear, user-facing error message.
 */
export function validatePhone(
  raw: string,
): { ok: true; phone: string } | { ok: false; error: string } {
  const phone = normalizePhone(raw);
  if (phone === null) {
    return {
      ok: false,
      error:
        "Invalid phone number. Please provide a valid Nigerian phone number (e.g. 08012345678 or +2348012345678).",
    };
  }
  return { ok: true, phone };
}
