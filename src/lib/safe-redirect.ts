/**
 * Safe authentication return URLs.
 *
 * Only same-origin relative paths are allowed (must start with exactly
 * one "/" and contain no scheme, host, backslash, or protocol-relative
 * "//"). Anything else falls back to the default. This prevents
 * open-redirect attacks through `redirect_url` parameters.
 */
export function getSafeReturnUrl(raw: string | string[] | undefined, fallback = "/account"): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return fallback;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return fallback;
  return value;
}

/**
 * Append a validated same-origin return URL to an auth page path
 * (frictionless auth §8): a guest who starts on /sign-in and taps
 * "create an account" inside Clerk must not lose the group they came
 * from — the sign-up page then returns them to the same group, and
 * vice versa. An unsafe return URL falls back to the default, exactly
 * like getSafeReturnUrl.
 */
export function withRedirectUrl(base: string, returnUrl: string | string[] | undefined): string {
  const safe = getSafeReturnUrl(returnUrl);
  return `${base}?redirect_url=${encodeURIComponent(safe)}`;
}
