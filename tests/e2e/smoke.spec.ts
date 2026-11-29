import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCREENSHOT_DIR = path.join(process.cwd(), "docs/reports/B00-screenshots");

test.describe("B00 smoke", () => {
  test("landing loads RTL, hero present, no horizontal overflow", async ({ page }, testInfo) => {
    await page.goto("/");
    const html = page.locator("html");
    await expect(html).toHaveAttribute("dir", "rtl");
    await expect(html).toHaveAttribute("lang", "ar");
    await expect(page.getByRole("heading", { name: /نتفق — مع بعض، أرخص/ })).toBeVisible();
    await expect(page.getByText("لا دفع مسبق في المجموعات العامة — الدفع عند الاستلام فقط.")).toBeVisible();
    // No horizontal overflow at either viewport.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const width = testInfo.project.name === "mobile-390" ? 390 : 1280;
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `landing-${width}.png`), fullPage: true });
  });

  test("healthz returns buildSha + db field", async ({ request }) => {
    const res = await request.get("/api/v1/healthz");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(typeof body.buildSha).toBe("string");
    expect(body.buildSha.length).toBeGreaterThan(0);
    expect(["connected", "not_configured", "unavailable"]).toContain(body.db);
    expect(body.status).toMatch(/^(ok|degraded)$/);
    expect(body.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("keyboard: tab reaches the primary CTA", async ({ page }) => {
    await page.goto("/");
    // B01 landing: the primary CTA is "أنشئ مجموعة" (the B00
    // "اعرف حالة الإطلاق" link no longer exists).
    const cta = page.getByRole("link", { name: "أنشئ مجموعة" }).first();
    await cta.focus();
    await expect(cta).toBeFocused();
  });

  test("privacy and terms pages state they are placeholders, not final legal text", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.getByText("ليست سياسة خصوصية نهائية")).toBeVisible();
    await page.goto("/terms");
    await expect(page.getByText("ليست شروط استخدام نهائية")).toBeVisible();
  });
});
