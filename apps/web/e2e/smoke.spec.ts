import { expect, test } from "@playwright/test";

test.describe("FixSpin Web Smoke & Auth Flows", () => {
  test("home page shows honest positioning disclaimer and navigation links", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Every device. One identity. Every repair recorded."
    );
    await expect(page.locator("footer")).toContainText(
      "NOT a government registry, manufacturer database, diagnostic tool"
    );
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeAttached();
  });

  test("health endpoint responds with valid JSON config status", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as { ok: boolean; region: string; currency: string };
    expect(body.ok).toBe(true);
    expect(body.region).toBe("IN");
    expect(body.currency).toBe("INR");
  });

  test("protected & auth pages render cleanly without crashing", async ({ page }) => {
    for (const route of [
      "/login",
      "/signup",
      "/dashboard",
      "/devices",
      "/shop",
      "/repairs",
      "/scan",
      "/transfers",
      "/notifications",
      "/pricing",
      "/settings/account",
      "/settings/privacy",
      "/admin"
    ]) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Application error");
    }
  });

  test("login and signup offer person and shop account flows with lightweight human check", async ({
    page
  }) => {
    const healthRes = await page.request.get("/api/health");
    const health = (await healthRes.json()) as { configured: boolean };

    await page.goto("/login");
    await expect(page.getByRole("button", { name: /^Person/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Shop/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Forgot password?" })).toBeVisible();

    await page.goto("/signup?type=shop");
    await expect(page.getByRole("heading", { name: "Create your FixSpin account" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Shop/ })).toBeVisible();
    if (health.configured) {
      await expect(page.getByLabel(/Human check:/)).toBeVisible();
    } else {
      await expect(page.getByText(/Setup required/)).toBeVisible();
    }
  });
});
