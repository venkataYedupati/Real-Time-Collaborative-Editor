import { expect, test } from "@playwright/test";

test("renders authentication screen", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Collaborative Editor" })).toBeVisible();
  await expect(page.locator(".segmented-control").getByRole("button", { name: "Login" })).toBeVisible();
  await expect(page.locator(".segmented-control").getByRole("button", { name: "Register" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Login" }).last()).toBeVisible();
});
