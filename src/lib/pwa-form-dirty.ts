/**
 * Dirty-form tracker — the guard behind safe service-worker updates.
 *
 * When a new service-worker version is waiting, the update prompt must
 * NOT force a reload while the user has unsaved work: the prompt is
 * deferred until every tracked form is saved or discarded. This module
 * is pure (no DOM access in the tracker itself) so the deferral logic
 * is unit-testable; `attachDirtyFormTracking` wires it to real forms.
 */

export type DirtyChangeListener = (anyDirty: boolean) => void;

export class DirtyFormTracker {
  private dirty = new Set<string>();
  private listeners = new Set<DirtyChangeListener>();

  /** Mark one form dirty (unsaved input) or clean (saved/discarded). */
  mark(formId: string, isDirty: boolean): void {
    const before = this.dirty.size > 0;
    if (isDirty) {
      this.dirty.add(formId);
    } else {
      this.dirty.delete(formId);
    }
    const after = this.dirty.size > 0;
    if (before !== after) {
      for (const listener of this.listeners) listener(after);
    }
  }

  /** True when the named form currently has unsaved changes. */
  isDirty(formId: string): boolean {
    return this.dirty.has(formId);
  }

  /** True when ANY tracked form has unsaved changes. */
  anyDirty(): boolean {
    return this.dirty.size > 0;
  }

  /** Mark every tracked form clean (e.g. after a submit/reset). */
  clearAll(): void {
    const before = this.dirty.size > 0;
    this.dirty.clear();
    if (before) {
      for (const listener of this.listeners) listener(false);
    }
  }

  /** Subscribe to any-dirty transitions. Returns an unsubscribe function. */
  subscribe(listener: DirtyChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** App-wide singleton used by the SW update prompt. */
export const dirtyFormTracker = new DirtyFormTracker();

/**
 * Decide whether the SW update prompt may be shown right now.
 * Never while a form is dirty; the caller re-checks (via subscribe)
 * when the tracker reports clean.
 */
export function mayShowUpdatePrompt(tracker: DirtyFormTracker): boolean {
  return !tracker.anyDirty();
}

type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isFieldElement(el: unknown): el is FieldElement {
  return (
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
  );
}

function fieldKey(el: FieldElement, fallback: () => string): string {
  return el.id || el.name || fallback();
}

function fieldState(el: FieldElement): string {
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    return el.checked ? "checked" : "";
  }
  return el.value;
}

/**
 * Attach global dirty tracking: the pristine value of every editable
 * field is snapshotted (at attach time, and on focus for fields added
 * later — e.g. wizard steps rendered on demand), and any input whose
 * current value differs from its pristine value marks the page dirty.
 * Submitting or resetting a form marks everything clean again.
 *
 * This is deliberately form-agnostic: the create wizard renders its
 * steps without a <form> element, so tracking only <form> submissions
 * would never see its unsaved input. Listens on `document` (capture)
 * so fields added later are covered too. Safe to call once per page
 * load.
 */
export function attachDirtyFormTracking(tracker: DirtyFormTracker = dirtyFormTracker): () => void {
  if (typeof document === "undefined") return () => undefined;
  const pristine = new Map<string, string>();
  const keyByElement = new WeakMap<FieldElement, string>();
  let anonymousCount = 0;

  function keyFor(el: FieldElement): string {
    let key = keyByElement.get(el);
    if (!key) {
      key = fieldKey(el, () => `field-${++anonymousCount}`);
      keyByElement.set(el, key);
    }
    return key;
  }

  function snapshot(el: FieldElement): void {
    const key = keyFor(el);
    if (!pristine.has(key)) pristine.set(key, fieldState(el));
  }

  function snapshotAll(root: ParentNode): void {
    root.querySelectorAll("input, textarea, select").forEach((el) => {
      if (isFieldElement(el)) snapshot(el);
    });
  }

  snapshotAll(document);

  const onFocusIn = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (target && isFieldElement(target)) snapshot(target);
  };
  const onInput = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (!target || !isFieldElement(target)) return;
    const key = keyFor(target);
    if (!pristine.has(key)) snapshot(target);
    tracker.mark(key, fieldState(target) !== pristine.get(key));
  };
  const onClean = (event: Event) => {
    const form = event.target as HTMLFormElement | null;
    if (form && form.tagName === "FORM") {
      // A submit/reset saves (or discards) the page's work: every
      // tracked field is clean again, and pristine values are
      // re-snapshotted for the post-submit state. Each page has one
      // primary form.
      tracker.clearAll();
      pristine.clear();
      snapshotAll(document);
    }
  };
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("input", onInput, true);
  document.addEventListener("change", onInput, true);
  document.addEventListener("submit", onClean, true);
  document.addEventListener("reset", onClean, true);
  return () => {
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onInput, true);
    document.removeEventListener("submit", onClean, true);
    document.removeEventListener("reset", onClean, true);
  };
}
