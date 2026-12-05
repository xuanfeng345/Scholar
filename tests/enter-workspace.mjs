export async function enterWorkspace(page) {
  await page.locator(".library, .first-run").first().waitFor();
  const skip = page.getByRole("button", { name: "跳过配置", exact: true });
  if (await skip.isVisible()) await skip.click();
  await page.locator(".library").waitFor();
}
