/**
 * PWA sign-out cache isolation (B02 workstream C).
 *
 * Single clearing path: the `nattafiq:signed-out` event. Whoever
 * observes a sign-out dispatches it; `PwaSignOutCleaner` (always
 * mounted, no Clerk dependency) does the work — delete every service
 * worker cache and clear PWA-stored sensitive state, so no
 * authenticated or private content survives into the next session.
 * The service worker itself stays registered (offline shell only).
 *
 * `PwaSignOutWatcher` bridges Clerk: it watches the Clerk session and
 * dispatches the event on a signed-in -> signed-out transition. It
 * uses useAuth(), so it is mounted only when Clerk is configured
 * (layout guards it); without Clerk there is no session to watch, and
 * the event listener still covers explicit sign-out flows and tests.
 */
"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef } from "react";
import { clearPwaCachesOnSignOut } from "@/lib/pwa-logout";

export const SIGNED_OUT_EVENT = "nattafiq:signed-out";

export function dispatchSignedOutEvent(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SIGNED_OUT_EVENT));
  }
}

export default function PwaSignOutCleaner() {
  useEffect(() => {
    const onSignedOut = () => {
      void clearPwaCachesOnSignOut().finally(() => {
        // B02f round 2 — live caveat: after sign-out the URL changed
        // to "/" but the previous page's content stayed rendered
        // (Clerk skips cache invalidation for sign-out on Next 15
        // and its internal router.refresh() can race/lose to the
        // cached RSC tree). A full reload of the (static) landing
        // page is cheap and unambiguous, and guarantees the
        // signed-out landing actually renders instead of stale
        // authenticated content.
        if (window.location.pathname !== "/") {
          window.location.assign("/");
        } else {
          window.location.reload();
        }
      });
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  return null;
}

export function PwaSignOutWatcher() {
  const { isSignedIn } = useAuth();
  const wasSignedIn = useRef<boolean | undefined>(undefined);

  useEffect(() => {
    if (wasSignedIn.current === true && isSignedIn === false) {
      dispatchSignedOutEvent();
    }
    wasSignedIn.current = isSignedIn;
  }, [isSignedIn]);

  return null;
}
