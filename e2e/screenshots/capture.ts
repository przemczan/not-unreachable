import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { sessionCookie } from "../fixtures.ts";
import { sampleUpdates, seedSampleData, type SampleData } from "./sample-data.ts";

/**
 * Takes docs/screenshots/<name>-<theme>.png of every section, in the light and the dark theme, with
 * the sample data of sample-data.ts. Run with `pnpm screenshots`, after `pnpm build`.
 */

const directory = join("docs", "screenshots");

type Viewer = "admin" | "second-factor" | "user" | "visitor";

interface Screen {
  readonly name: string;
  readonly viewer: Viewer;
  readonly path: string | ((data: SampleData) => string);
  /** Text that shows once the screen has its data. */
  readonly ready: string | RegExp;
  readonly prepare?: (page: Page) => Promise<void>;
}

const screens: readonly Screen[] = [
  { name: "sign-in", viewer: "visitor", path: "/sign-in", ready: "Continue with Google" },
  { name: "two-step-sign-in", viewer: "second-factor", path: "/sign-in/second-factor", ready: "Two-step sign-in" },
  {
    name: "invitation",
    viewer: "visitor",
    path: (data) => `/invitation/${data.invitationToken}`,
    ready: "Create your account",
    prepare: async (page) => {
      await page.getByLabel("Username").fill("nora");
      await page.getByLabel("Display name").fill("Nora Weiss");
    },
  },

  { name: "admin-dashboard", viewer: "admin", path: "/admin/dashboard", ready: "Share link created" },
  { name: "admin-files", viewer: "admin", path: (data) => `/admin/files/${data.projectsResourceId}`, ready: "Project plan.pdf" },
  {
    name: "admin-share-dialog",
    viewer: "admin",
    path: (data) => `/admin/files/${data.projectsResourceId}`,
    ready: "Project plan.pdf",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Share Project plan.pdf" }).click();
      const dialog = page.getByRole("dialog", { name: "Share Project plan.pdf" });
      await dialog.getByRole("switch", { name: "Require a password" }).check();
      await dialog.getByLabel("Password", { exact: true }).fill("open sesame 2026");
    },
  },
  { name: "admin-share-links", viewer: "admin", path: "/admin/share-links", ready: "Brand guidelines" },
  { name: "admin-users", viewer: "admin", path: "/admin/users", ready: "Maya Lindqvist" },
  { name: "admin-user-files", viewer: "admin", path: (data) => `/admin/users/${data.userId}/files`, ready: "Thesis draft.docx" },
  { name: "admin-invitations", viewer: "admin", path: "/admin/users/invitations", ready: "nora@example.com" },
  { name: "admin-audit-log", viewer: "admin", path: "/admin/audit-log", ready: "Share link created" },
  { name: "admin-resources", viewer: "admin", path: "/admin/resources", ready: "/srv/projects" },
  { name: "admin-settings-security", viewer: "admin", path: "/admin/settings/security", ready: "Admin idle timeout" },
  { name: "admin-settings-email", viewer: "admin", path: "/admin/settings/email", ready: "SMTP server" },
  { name: "admin-settings-sign-in-providers", viewer: "admin", path: "/admin/settings/sign-in-providers", ready: "Example Identity" },
  { name: "admin-settings-limits", viewer: "admin", path: "/admin/settings/limits", ready: "Save changes" },
  { name: "admin-settings-updates", viewer: "admin", path: "/admin/settings/updates", ready: "NotUnreachable 1.3.0 is available" },

  { name: "user-files", viewer: "user", path: "/files", ready: "Thesis draft.docx" },
  { name: "user-shared-with-me", viewer: "user", path: "/shared", ready: "Project plan.pdf" },

  { name: "account-profile", viewer: "admin", path: "/settings/profile", ready: "Display name" },
  { name: "account-password", viewer: "admin", path: "/settings/password", ready: "Current password" },
  { name: "account-two-step-sign-in", viewer: "admin", path: "/settings/two-step-sign-in", ready: "YubiKey 5C" },
  { name: "account-linked-sign-ins", viewer: "user", path: "/settings/linked-sign-ins", ready: "GitHub" },
  { name: "account-sessions", viewer: "admin", path: "/settings/sessions", ready: "This session" },

  { name: "share-folder", viewer: "visitor", path: (data) => `/s/${data.folderLinkToken}`, ready: "Walkthrough.mp4" },
  { name: "share-password", viewer: "visitor", path: (data) => `/s/${data.passwordLinkToken}`, ready: "This link needs a password." },
];

// One seeding serves every screen: after a failure a new worker would seed the same database again.
test.describe.configure({ mode: "serial" });

let data: SampleData;

test.beforeAll(() => {
  data = seedSampleData();
});

test.afterAll(() => {
  rmSync(data.folder, { recursive: true, force: true });
});

function sessionOf(viewer: Viewer): string | null {
  const sessions: Record<Viewer, string | null> = {
    admin: data.adminSession,
    "second-factor": data.secondFactorSession,
    user: data.userSession,
    visitor: null,
  };
  return sessions[viewer];
}

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    // The app follows the system's colour scheme until someone picks a theme.
    test.use({ colorScheme: theme });

    for (const screen of screens) {
      test(screen.name, async ({ page, baseURL }) => {
        const token = sessionOf(screen.viewer);
        if (token !== null) await page.context().addCookies([sessionCookie(baseURL ?? "", token)]);
        await page.route("**/api/v1/admin/updates", (route) => route.fulfill({ json: sampleUpdates }));

        await page.goto(typeof screen.path === "string" ? screen.path : screen.path(data));
        await expect(page.getByText(screen.ready).filter({ visible: true }).first()).toBeVisible();
        await screen.prepare?.(page);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(directory, `${screen.name}-${theme}.png`), animations: "disabled", caret: "hide" });
      });
    }
  });
}
