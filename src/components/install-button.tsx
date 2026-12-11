/**
 * InstallButton — the explicit, user-initiated install entry point on
 * the account page. It only asks the PwaInstallPrompt component to
 * evaluate the install moment (Android prompt / iOS guidance / silent
 * when unavailable); it never prompts on page load.
 */
"use client";

import { INSTALL_REQUEST_EVENT } from "./pwa-install-prompt";

export default function InstallButton() {
  function requestInstall() {
    window.dispatchEvent(new CustomEvent(INSTALL_REQUEST_EVENT));
  }
  return (
    <button type="button" className="btn-secondary" data-testid="install-button" onClick={requestInstall}>
      تثبيت التطبيق على جهازي
    </button>
  );
}
