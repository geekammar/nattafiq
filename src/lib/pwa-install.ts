/**
 * Install-prompt helpers — pure, unit-testable decisions behind the
 * contextual install UI (src/components/pwa-install-prompt.tsx).
 *
 * Policy (approved PWA decision): the install prompt is NEVER shown on
 * initial page load and NEVER blocks. It appears only when the user is
 * in a relevant place (after a successful join, or from the account
 * page) and explicitly asks — or is offered — installation there.
 * Dismissal is remembered for 30 days.
 */

export const PWA_INSTALL_DISMISSED_KEY = "nattafiq-install-dismissed-at";
export const PWA_INSTALL_DISMISS_DAYS = 30;

/** iOS Safari / iPadOS: no beforeinstallprompt; use Add-to-Home-Screen guidance. */
export function isIosDevice(userAgent: string, platform: string, maxTouchPoints: number): boolean {
  if (/iphone|ipad|ipod/i.test(userAgent)) return true;
  // iPadOS 13+ reports platform "MacIntel" with touch support.
  return platform === "MacIntel" && maxTouchPoints > 1;
}

/** True when the page is already running as an installed (standalone) app. */
export function isStandaloneDisplayMode(
  matchMediaStandalone: boolean,
  navigatorStandalone?: boolean,
): boolean {
  return matchMediaStandalone || navigatorStandalone === true;
}

/** True when a stored dismissal is still inside its 30-day window. */
export function isInstallDismissed(dismissedAtMs: number | null, nowMs: number): boolean {
  if (dismissedAtMs === null) return false;
  const ageMs = nowMs - dismissedAtMs;
  if (ageMs < 0) return false; // Clock moved backwards — treat as not dismissed.
  return ageMs < PWA_INSTALL_DISMISS_DAYS * 24 * 60 * 60 * 1000;
}

export type InstallSurface = "android-prompt" | "ios-guidance" | "none";

/**
 * Which install surface (if any) to show when the user reaches a
 * contextual install moment. Never shown when already installed, when
 * the user dismissed recently, or when neither install path exists
 * (then the caller stays silent — no error, no nagging).
 */
export function decideInstallSurface(options: {
  isStandalone: boolean;
  dismissed: boolean;
  hasBeforeInstallPrompt: boolean;
  isIos: boolean;
}): InstallSurface {
  if (options.isStandalone || options.dismissed) return "none";
  if (options.hasBeforeInstallPrompt) return "android-prompt";
  if (options.isIos) return "ios-guidance";
  return "none";
}

/** Read a stored dismissal timestamp from a Storage-like object. */
export function readInstallDismissedAt(storage: Storage | undefined): number | null {
  if (!storage) return null;
  const raw = storage.getItem(PWA_INSTALL_DISMISSED_KEY);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Remember a dismissal (now) in a Storage-like object. */
export function writeInstallDismissedAt(storage: Storage | undefined, nowMs: number): void {
  if (!storage) return;
  try {
    storage.setItem(PWA_INSTALL_DISMISSED_KEY, String(nowMs));
  } catch {
    // Storage may be unavailable (private mode) — dismissal is best-effort.
  }
}
