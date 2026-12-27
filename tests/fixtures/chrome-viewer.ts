import type { Page } from "playwright-core";

/** The manual viewer is separate from Cua agent settings. */
export async function openChromeViewer(page: Page) {
  const control = page.getByRole("button", { name: "Chrome viewer", exact: true });
  if (!await control.isVisible()) {
    const chrome = page.getByRole("button", { name: "Connected Chrome", exact: true });
    if (!await chrome.isVisible()) {
      const menu = page.getByRole("button", { name: "Agent list menu", exact: true });
      if (!await menu.isVisible()) await page.getByRole("button", { name: "Agents", exact: true }).click();
      await menu.click();
      await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    }
    await chrome.click();
  }
  await control.click();
}
