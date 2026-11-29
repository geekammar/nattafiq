import { describe, expect, it } from "vitest";
import { getSafeReturnUrl } from "@/lib/safe-redirect";

describe("getSafeReturnUrl", () => {
  it("allows same-origin relative paths", () => {
    expect(getSafeReturnUrl("/account")).toBe("/account");
    expect(getSafeReturnUrl("/admin")).toBe("/admin");
    expect(getSafeReturnUrl("/account?x=1")).toBe("/account?x=1");
  });

  it("falls back for missing input", () => {
    expect(getSafeReturnUrl(undefined)).toBe("/account");
    expect(getSafeReturnUrl("")).toBe("/account");
  });

  it("rejects absolute URLs and protocol-relative paths (open redirect)", () => {
    expect(getSafeReturnUrl("https://evil.example.com")).toBe("/account");
    expect(getSafeReturnUrl("//evil.example.com")).toBe("/account");
    expect(getSafeReturnUrl("javascript:alert(1)")).toBe("/account");
    expect(getSafeReturnUrl("/\\evil.example.com")).toBe("/account");
  });

  it("uses the first value of an array and a custom fallback", () => {
    expect(getSafeReturnUrl(["/admin", "/account"])).toBe("/admin");
    expect(getSafeReturnUrl("https://evil.example.com", "/admin")).toBe("/admin");
  });
});
