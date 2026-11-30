/**
 * PwaRegister — service-worker registration + safe update prompt.
 *
 * - Registers /sw.js only when supported AND in a production build
 *   (or when NEXT_PUBLIC_PWA_DEV_SW=true, the local e2e escape hatch —
 *   dev servers never register a worker by default, so a stale dev
 *   worker can never shadow local development).
 * - Registration failure never breaks the app: it is caught and ignored.
 * - When a new worker is waiting, the update prompt appears ONLY when
 *   no form on the page is dirty. While a form is dirty the prompt is
 *   deferred; it appears automatically once the form is saved or
 *   discarded (dirty tracker subscription). Accepting sends
 *   SKIP_WAITING; the page reloads only on controllerchange after the
 *   user accepted — never a forced reload.
 * - The prompt is a non-blocking banner above the bottom nav, with a
 *   dismiss ("لاحقًا") action.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  attachDirtyFormTracking,
  dirtyFormTracker,
  mayShowUpdatePrompt,
} from "@/lib/pwa-form-dirty";

function swRegistrationEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (!("serviceWorker" in navigator)) return false;
  if (process.env.NODE_ENV === "production") return true;
  return process.env.NEXT_PUBLIC_PWA_DEV_SW === "true";
}

export default function PwaRegister() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [promptVisible, setPromptVisible] = useState(false);
  const [updateAccepted, setUpdateAccepted] = useState(false);
  const waitingRef = useRef<ServiceWorker | null>(null);

  // Show the prompt as soon as it is safe; defer while a form is dirty.
  const maybeShowPrompt = useCallback(() => {
    if (!waitingRef.current) return;
    if (mayShowUpdatePrompt(dirtyFormTracker)) {
      setPromptVisible(true);
    }
  }, []);

  useEffect(() => {
    if (!swRegistrationEnabled()) return;
    const detachTracking = attachDirtyFormTracking();
    let cancelled = false;

    const onUpdateFound = (registration: ServiceWorkerRegistration) => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (cancelled) return;
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          waitingRef.current = installing;
          setWaitingWorker(installing);
          maybeShowPrompt();
        }
      });
    };

    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        if (cancelled) return;
        if (registration.waiting) {
          waitingRef.current = registration.waiting;
          setWaitingWorker(registration.waiting);
          maybeShowPrompt();
        }
        registration.addEventListener("updatefound", () => onUpdateFound(registration));
      })
      .catch(() => {
        // SW registration failure must never break the app.
      });

    // A form becoming clean while an update waits -> show the prompt.
    const unsubscribe = dirtyFormTracker.subscribe((anyDirty) => {
      if (!anyDirty) maybeShowPrompt();
    });

    // Reload only after the user accepted the update and the new
    // worker takes control.
    const onControllerChange = () => {
      if (updateAccepted) {
        window.location.reload();
      }
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    return () => {
      cancelled = true;
      detachTracking();
      unsubscribe();
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
    // updateAccepted is read inside the controllerchange handler via
    // closure; re-subscribing on change keeps it fresh.
  }, [maybeShowPrompt, updateAccepted]);

  function acceptUpdate() {
    if (!waitingWorker) return;
    setUpdateAccepted(true);
    setPromptVisible(false);
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
  }

  function dismissUpdate() {
    // Dismissed for this waiting worker only; a future version prompts again.
    setPromptVisible(false);
  }

  if (!promptVisible) return null;
  return (
    <div
      role="alertdialog"
      aria-label="تحديث متاح"
      data-testid="pwa-update-prompt"
      className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-lg border border-border bg-card p-4 shadow-modal"
    >
      <p className="font-bold text-ink">يوجد تحديث جديد لنتفق.</p>
      <p className="mt-1 text-sm text-muted">حدّث الآن للحصول على أحدث نسخة. لن تفقد أي بيانات محفوظة.</p>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-primary flex-1" onClick={acceptUpdate}>
          حدّث الآن
        </button>
        <button type="button" className="btn-secondary flex-1" onClick={dismissUpdate}>
          لاحقًا
        </button>
      </div>
    </div>
  );
}
