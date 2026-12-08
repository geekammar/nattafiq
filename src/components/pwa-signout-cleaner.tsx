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
import { useEffect } from "react";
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
        // B02f round 3 — race hardening (live caveat, intermittent):
        // after sign-out the URL changed to "/" but the previous
        // page's content stayed rendered. Clerk's own soft
        // navigation can still be settling when this fires, so
        // navigating immediately can lose to it (or land while the
        // old RSC tree is still the rendered one). Wait one beat
        // for Clerk's navigation to settle, then force a real
        // document load — assign("/") from anywhere else, reload()
        // when already there — and schedule it only once, so a
        // double-dispatched event cannot queue two reloads.
        if (signOutReloadScheduled) return;
        signOutReloadScheduled = true;
        window.setTimeout(() => {
          if (window.location.pathname !== "/") {
            window.location.assign("/");
          } else {
            window.location.reload();
          }
        }, 300);
      });
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  return null;
}

/**
 * Module-level, not a ref (B02f round 3): the watcher must survive
 * a remount of the layout tree during the auth transition — a ref
 * dies with its component instance, and a remount between
 * "signed in" and "signed out" would lose the transition and never
 * dispatch the event (one candidate cause of the intermittent
 * stale-content-after-sign-out seen live). Module state lives for
 * the page lifetime and resets on a full load, which is exactly
 * the boundary where a transition can no longer be observed.
 * The same flag doubles as the once-only guard for the cleaner's
 * delayed reload above.
 */
let lastKnownSignedIn: boolean | undefined;
let signOutReloadScheduled = false;

export function PwaSignOutWatcher() {
  const { isSignedIn } = useAuth();

  useEffect(() => {
    if (lastKnownSignedIn === true && isSignedIn === false) {
      dispatchSignedOutEvent();
    }
    lastKnownSignedIn = isSignedIn;
  }, [isSignedIn]);

  return null;
}
