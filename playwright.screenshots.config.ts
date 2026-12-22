import { defineConfig, devices } from "@playwright/test";

// The sample data stands in for a release check, so the server never asks GitHub. The server
// inherits this from the environment, as playwright.config.ts doesn't set it.
process.env["UPDATE_CHECK"] = "false";

const { default: endToEnd } = await import("./playwright.config.ts");

/** Takes the screenshots in docs/screenshots/ (`pnpm screenshots`), on the end-to-end tests' server with sample data. */
export default defineConfig({
  ...endToEnd,
  testMatch: "screenshots/capture.ts",
  workers: 1,
  retries: 0,
  projects: [{ name: "screenshots", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } }],
});
