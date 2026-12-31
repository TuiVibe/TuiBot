const SHORTCODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * Instagram/Threads shortcode (base64url of the 64-bit media id/post id) to
 * the decimal id string. Returns null for empty, invalid or overlong codes.
 */
export function shortcodeToMediaId(code: string): string | null {
  if (!code || code.length > 20) return null;
  let value = 0n;
  for (const char of code) {
    const digit = SHORTCODE_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = value * 64n + BigInt(digit);
  }
  return value > 0n ? value.toString() : null;
}
