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
