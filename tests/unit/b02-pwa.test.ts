/**
 * B02 workstream C (PWA) unit tests.
 *
 * Covers: manifest validity + brand-token colours + icon dimensions,
 * service-worker allowlist logic (every forbidden category), the
 * dirty-form deferral behind safe SW updates, logout cache isolation,
 * and install-surface decisions. No network, no database.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PWA_CACHE_NAME_PREFIX,
  PWA_NEVER_CACHE_PREFIXES,
  PWA_OFFLINE_URL,
  PWA_PRECACHE_URLS,
  isCacheableStaticUrl,
  isNeverCachedUrl,
  isStorableResponse,
} from "@/lib/pwa-cache-policy";
import { DirtyFormTracker, mayShowUpdatePrompt } from "@/lib/pwa-form-dirty";
import {
  clearAllServiceWorkerCaches,
  clearPwaSensitiveState,
  type CacheStorageLike,
} from "@/lib/pwa-logout";
import {
  decideInstallSurface,
  isInstallDismissed,
  isIosDevice,
  isStandaloneDisplayMode,
  readInstallDismissedAt,
  writeInstallDismissedAt,
} from "@/lib/pwa-install";
import { getSafeReturnUrl } from "@/lib/safe-redirect";

const ROOT = path.resolve(process.cwd());
const ORIGIN = "http://localhost:3103";

function pngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  // PNG signature (8 bytes) + IHDR chunk: width @ bytes 16-19, height @ 20-23, big-endian.
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(buf.toString("ascii", 12, 16)).toBe("IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("manifest", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf-8")) as Record<
    string,
    unknown
  >;
  const tokens = JSON.parse(
    readFileSync(path.join(ROOT, "docs/brand-kit/code/design-tokens.json"), "utf-8"),
  ) as { color: { primary: { value: string }; surface: { base: { value: string } } } };

  it("has stable identity, RTL Arabic metadata, and standalone display", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.dir).toBe("rtl");
    expect(manifest.lang).toBe("ar");
    expect(manifest.name).toContain("نتفق");
    expect(manifest.short_name).toBe("نتفق");
  });

  it("uses brand-token colours for theme and background", () => {
    expect(manifest.theme_color).toBe(tokens.color.primary.value);
    expect(manifest.background_color).toBe(tokens.color.surface.base.value);
    expect(manifest.theme_color).toBe("#0B5ED7");
    expect(manifest.background_color).toBe("#F7F9FC");
  });

  it("declares 192 + 512 + maskable icons whose files exist", () => {
    const icons = manifest.icons as { src: string; sizes: string; type: string; purpose?: string }[];
    const byKey = new Map(icons.map((i) => [`${i.sizes}:${i.purpose ?? "any"}`, i]));
    expect(byKey.has("192x192:any")).toBe(true);
    expect(byKey.has("512x512:any")).toBe(true);
    expect(byKey.has("512x512:maskable")).toBe(true);
    for (const icon of icons) {
      expect(icon.type).toBe("image/png");
      expect(existsSync(path.join(ROOT, "public", icon.src))).toBe(true);
    }
  });
});

describe("PWA icons", () => {
  it("have the exact pixel dimensions the manifest promises", () => {
    expect(pngDimensions(path.join(ROOT, "public/icons/icon-192.png"))).toEqual({ width: 192, height: 192 });
    expect(pngDimensions(path.join(ROOT, "public/icons/icon-512.png"))).toEqual({ width: 512, height: 512 });
    expect(pngDimensions(path.join(ROOT, "public/icons/icon-maskable-512.png"))).toEqual({
      width: 512,
      height: 512,
    });
    expect(pngDimensions(path.join(ROOT, "public/icons/apple-touch-icon-180.png"))).toEqual({
      width: 180,
      height: 180,
    });
  });
});

describe("service-worker caching policy", () => {
  it("caches only explicitly approved static assets", () => {
    for (const url of PWA_PRECACHE_URLS) {
      expect(isCacheableStaticUrl(url, ORIGIN)).toBe(true);
    }
    expect(isCacheableStaticUrl("/_next/static/chunks/app/page-abc123.js", ORIGIN)).toBe(true);
    expect(isCacheableStaticUrl("/_next/static/css/main-def456.css", ORIGIN)).toBe(true);
    expect(isCacheableStaticUrl("/_next/static/media/tajawal-400.woff2", ORIGIN)).toBe(true);
    expect(isCacheableStaticUrl("/brand/social-card.svg", ORIGIN)).toBe(true);
    expect(isCacheableStaticUrl("/icons/icon-192.png", ORIGIN)).toBe(true);
  });

  it("never caches any forbidden category", () => {
    const forbidden = [
      "/api/v1/groups",
      "/api/v1/groups/1/payment-instructions",
      "/api/v1/healthz",
      "/account",
      "/account?x=1",
      "/admin",
      "/admin/reports",
      "/g/some-group",
      "/invite/abc123token",
      "/my-groups",
      "/my-groups/123",
      "/my-reservations",
      "/my-reservations/123",
      "/groups/new",
      "/sign-in",
      "/sign-up",
      "/_next/data/development/g/slug.json",
    ];
    for (const url of forbidden) {
      expect(isNeverCachedUrl(url, ORIGIN)).toBe(true);
      expect(isCacheableStaticUrl(url, ORIGIN)).toBe(false);
    }
    // Every declared prefix is covered by at least one case above.
    for (const prefix of PWA_NEVER_CACHE_PREFIXES) {
      expect(forbidden.some((u) => u === prefix || u.startsWith(prefix))).toBe(true);
    }
  });

  it("never caches cross-origin, unparseable, or non-static URLs", () => {
    expect(isCacheableStaticUrl("https://evil.example.com/brand/logo-icon.svg", ORIGIN)).toBe(false);
    expect(isNeverCachedUrl("https://evil.example.com/x", ORIGIN)).toBe(true);
    expect(isCacheableStaticUrl("/", ORIGIN)).toBe(false);
    expect(isCacheableStaticUrl("/privacy", ORIGIN)).toBe(false);
    expect(isCacheableStaticUrl("/_next/static/chunks/page.json", ORIGIN)).toBe(false);
  });

  it("never stores no-store responses, even for cacheable URLs", () => {
    expect(isStorableResponse(200, null)).toBe(true);
    expect(isStorableResponse(200, "public, max-age=31536000")).toBe(true);
    expect(isStorableResponse(200, "no-store")).toBe(false);
    expect(isStorableResponse(200, "private, no-store, max-age=0")).toBe(false);
    expect(isStorableResponse(200, "no-cache")).toBe(true); // no-cache != no-store
    expect(isStorableResponse(404, null)).toBe(false);
    expect(isStorableResponse(500, null)).toBe(false);
  });

  it("the service worker text mirrors the same allowlist (no drift)", () => {
    const sw = readFileSync(path.join(ROOT, "public/sw.js"), "utf-8");
    expect(sw).toContain(`nattafiq-static-`);
    expect(sw).toContain(PWA_CACHE_NAME_PREFIX);
    for (const url of PWA_PRECACHE_URLS) {
      expect(sw).toContain(`"${url}"`);
    }
    for (const prefix of PWA_NEVER_CACHE_PREFIXES) {
      expect(sw).toContain(`"${prefix}"`);
    }
    expect(sw).toContain("SKIP_WAITING");
    // The real self.skipWaiting() call appears exactly once — inside
    // the message handler, i.e. only after the user accepts the update
    // prompt. Never on install.
    expect(sw.match(/self\.skipWaiting\(\)/g)?.length).toBe(1);
    const installBlock = sw.slice(sw.indexOf('addEventListener("install"'), sw.indexOf('addEventListener("activate"'));
    expect(installBlock).not.toContain("self.skipWaiting()");
    expect(sw).not.toContain('addEventListener("sync"');
    expect(sw).not.toContain("sync.register");
    expect(sw).toContain(PWA_OFFLINE_URL);
  });
});

describe("safe SW updates — dirty-form deferral", () => {
  it("marks forms dirty/clean and reports any-dirty", () => {
    const tracker = new DirtyFormTracker();
    expect(tracker.anyDirty()).toBe(false);
    expect(mayShowUpdatePrompt(tracker)).toBe(true);
    tracker.mark("create-group", true);
    expect(tracker.isDirty("create-group")).toBe(true);
    expect(tracker.anyDirty()).toBe(true);
    expect(mayShowUpdatePrompt(tracker)).toBe(false);
    tracker.mark("create-group", false);
    expect(tracker.anyDirty()).toBe(false);
    expect(mayShowUpdatePrompt(tracker)).toBe(true);
  });

  it("one dirty form blocks the prompt even when others are clean", () => {
    const tracker = new DirtyFormTracker();
    tracker.mark("a", true);
    tracker.mark("b", true);
    tracker.mark("a", false);
    expect(mayShowUpdatePrompt(tracker)).toBe(false);
    tracker.mark("b", false);
    expect(mayShowUpdatePrompt(tracker)).toBe(true);
  });

  it("notifies subscribers only on any-dirty transitions", () => {
    const tracker = new DirtyFormTracker();
    const seen: boolean[] = [];
    const unsubscribe = tracker.subscribe((anyDirty) => seen.push(anyDirty));
    tracker.mark("a", true); // false -> true: notify
    tracker.mark("b", true); // stays true: no notify
    tracker.mark("a", false); // stays true: no notify
    tracker.mark("b", false); // true -> false: notify
    unsubscribe();
    tracker.mark("c", true); // unsubscribed: no notify
    expect(seen).toEqual([true, false]);
  });

  it("clearAll marks everything clean and notifies once", () => {
    const tracker = new DirtyFormTracker();
    const seen: boolean[] = [];
    tracker.subscribe((anyDirty) => seen.push(anyDirty));
    tracker.mark("a", true);
    tracker.mark("b", true);
    tracker.clearAll();
    expect(tracker.anyDirty()).toBe(false);
    expect(seen).toEqual([true, false]);
    tracker.clearAll(); // already clean: no second notification
    expect(seen).toEqual([true, false]);
  });
});

describe("logout cache isolation", () => {
  class FakeCacheStorage implements CacheStorageLike {
    private names = new Set<string>(["nattafiq-static-v1", "nattafiq-static-v0", "other"]);
    async keys(): Promise<string[]> {
      return [...this.names];
    }
    async delete(name: string): Promise<boolean> {
      return this.names.delete(name);
    }
  }

  it("deletes every cache the SW owns", async () => {
    const storage = new FakeCacheStorage();
    const deleted = await clearAllServiceWorkerCaches(storage);
    expect(deleted.sort()).toEqual(["nattafiq-static-v0", "nattafiq-static-v1", "other"].sort());
    expect(await storage.keys()).toEqual([]);
  });

  it("is a no-op without CacheStorage", async () => {
    await expect(clearAllServiceWorkerCaches(undefined)).resolves.toEqual([]);
  });

  it("clears PWA sensitive state but keeps the install-dismissal preference", () => {
    const store = new Map<string, string>([
      ["nattafiq-pwa-push-token", "secret"],
      ["nattafiq-install-dismissed-at", "123"],
      ["other-key", "keep"],
    ]);
    const fakeStorage = {
      length: store.size,
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    } as unknown as Storage;
    const removed = clearPwaSensitiveState(fakeStorage);
    expect(removed).toEqual(["nattafiq-pwa-push-token"]);
    expect(store.has("nattafiq-install-dismissed-at")).toBe(true);
    expect(store.has("other-key")).toBe(true);
  });
});

describe("install-surface decisions", () => {
  it("detects iOS (including iPadOS 13+ MacIntel + touch)", () => {
    expect(isIosDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)", "iPhone", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", "MacIntel", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", "MacIntel", 0)).toBe(false);
    expect(isIosDevice("Mozilla/5.0 (Linux; Android 14)", "Linux armv8l", 5)).toBe(false);
  });

  it("detects standalone display mode", () => {
    expect(isStandaloneDisplayMode(true, undefined)).toBe(true);
    expect(isStandaloneDisplayMode(false, true)).toBe(true);
    expect(isStandaloneDisplayMode(false, false)).toBe(false);
  });

  it("remembers dismissal for 30 days", () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    expect(isInstallDismissed(now - 29 * day, now)).toBe(true);
    expect(isInstallDismissed(now - 31 * day, now)).toBe(false);
    expect(isInstallDismissed(null, now)).toBe(false);
    expect(isInstallDismissed(now + day, now)).toBe(false);
  });

  it("chooses the right surface — never when installed or dismissed", () => {
    const base = { isStandalone: false, dismissed: false, hasBeforeInstallPrompt: true, isIos: false };
    expect(decideInstallSurface(base)).toBe("android-prompt");
    expect(decideInstallSurface({ ...base, isStandalone: true })).toBe("none");
    expect(decideInstallSurface({ ...base, dismissed: true })).toBe("none");
    expect(decideInstallSurface({ ...base, hasBeforeInstallPrompt: false, isIos: true })).toBe("ios-guidance");
    expect(decideInstallSurface({ ...base, hasBeforeInstallPrompt: false, isIos: false })).toBe("none");
    // iOS never gets the Android prompt.
    expect(decideInstallSurface({ ...base, hasBeforeInstallPrompt: true, isIos: true })).toBe("android-prompt");
  });

  it("round-trips the dismissal timestamp through storage", () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as unknown as Storage;
    expect(readInstallDismissedAt(fake)).toBeNull();
    writeInstallDismissedAt(fake, 1700000000000);
    expect(readInstallDismissedAt(fake)).toBe(1700000000000);
  });
});

describe("auth deep links — same-origin return URLs", () => {
  it("keeps invite return URLs same-origin (no open redirect)", () => {
    expect(getSafeReturnUrl("/invite/abc123token")).toBe("/invite/abc123token");
    expect(getSafeReturnUrl("/invite/abc123token?x=1")).toBe("/invite/abc123token?x=1");
    expect(getSafeReturnUrl("https://evil.example.com/invite/abc123token")).toBe("/account");
    expect(getSafeReturnUrl("//evil.example.com/invite/x")).toBe("/account");
  });
});
