import { expect, test, type Page } from "@playwright/test";
import { seedAdminSession, seedUserWithSession, sessionCookie } from "./fixtures.ts";

/** The layouts on the narrowest phone: nothing in the top bar overlaps, and no page scrolls sideways. */
test.use({ viewport: { width: 320, height: 640 } });

async function expectFitsTheScreen(page: Page): Promise<void> {
  await expect(page.getByRole("img", { name: "NotUnreachable", exact: true })).toBeVisible();
  const { scrollWidth, clientWidth } = await page.evaluate(() => document.documentElement);
  expect(scrollWidth).toBe(clientWidth);
}

/** Expects the top bar's logo, links and buttons to be on the screen, each clear of the others. */
async function expectNoOverlapInTheTopBar(page: Page): Promise<void> {
  const banner = page.getByRole("banner");
  const controls = [
    ...(await banner.getByRole("img", { name: "NotUnreachable", exact: true }).all()),
    ...(await banner.getByRole("link").all()),
    ...(await banner.getByRole("button").all()),
  ];
  const boxes = await Promise.all(
    controls.map(async (control) => ({
      name: (await control.getAttribute("aria-label")) ?? (await control.textContent()),
      box: await control.boundingBox(),
    })),
  );
  for (const [index, { name, box }] of boxes.entries()) {
    if (box === null) throw new Error(`"${name}" isn't shown`);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    for (const { box: other } of boxes.slice(index + 1)) {
      if (other === null) continue;
      const apart =
        box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y || other.y + other.height <= box.y;
      expect(apart, `"${name}" overlaps another control`).toBe(true);
    }
  }
}

test("the sign-in page fits a phone", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expectFitsTheScreen(page);
});

test("a user's navigation fits a phone", async ({ page, context, baseURL }) => {
  await context.addCookies([sessionCookie(baseURL ?? "", seedUserWithSession("phoebe").sessionToken)]);
  await page.goto("/files");
  await expect(page.getByRole("link", { name: "Shared with me" })).toBeVisible();
  await expectFitsTheScreen(page);
  await expectNoOverlapInTheTopBar(page);
});

test("the admin's sidebar starts collapsed on a phone", async ({ page, context, baseURL }) => {
  await context.addCookies([sessionCookie(baseURL ?? "", seedAdminSession())]);
  await page.goto("/admin/dashboard");
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expectFitsTheScreen(page);
  await expectNoOverlapInTheTopBar(page);
});
