import { expect, test } from "@playwright/test";

test.describe("SpeechAI auth pages", () => {
  test("renders the login form without a backend", async ({ page }) => {
    await page.goto("/login");

    await expect(
      page.getByRole("heading", { name: /sign in to speechai/i, level: 3 }),
    ).toBeVisible();

    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("button", { name: /^sign in$/i })).toBeVisible();

    // Public demo credentials are shown with a one-click sign-in.
    await expect(page.getByText("demo@ovozai.uz")).toBeVisible();
    await expect(page.getByRole("button", { name: /demo account/i })).toBeVisible();

    // Link through to the registration page.
    await expect(page.getByRole("link", { name: /create one/i })).toBeVisible();
  });

  test("links from the landing header to sign in", async ({ page }) => {
    await page.goto("/");
    await page
      .getByRole("banner")
      .getByRole("button", { name: /sign in/i })
      .click();
    await expect(page).toHaveURL(/\/login$/);
  });
});
