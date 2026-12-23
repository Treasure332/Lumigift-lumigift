import { defineConfig, devices } from "@playwright/test";

/**
 * Main Playwright configuration.
 *
 * Projects defined here:
 *   Desktop browsers (Issue #126 — cross-browser coverage):
 *     • chromium   — Desktop Chrome
 *     • firefox    — Desktop Firefox
 *     • webkit     — Desktop Safari (WebKit)
 *
 *   Mobile viewports (Issue #125 — mobile viewport coverage):
 *     • mobile-chrome   — Pixel 5 (Android / Chromium)
 *     • mobile-safari   — iPhone 12 (iOS / WebKit)
 *
 *   Mobile viewport E2E coverage (Issue #712 — send/claim flows):
 *     • mobile-375-chromium — iPhone SE viewport (375 × 812) on Chromium
 *     • mobile-375-webkit   — iPhone SE viewport (375 × 812) on WebKit
 *     • mobile-390-chromium — iPhone 14 viewport (390 × 844) on Chromium
 *     • mobile-390-webkit   — iPhone 14 viewport (390 × 844) on WebKit
 *
 *   Failure screenshots are captured via `screenshot: "only-on-failure"` and
 *   uploaded as CI artifacts by the workflow.
 *
 * All projects run through Playwright route-interception mocks so no real
 * money ever moves and no live external services are contacted.
 *
 * Browser failure triage
 * ──────────────────────
 * When a test fails on a specific browser/device project:
 *  1. Check the HTML report (`playwright-report/`) — filter by project name.
 *  2. Inspect the attached screenshots / video for the failing step.
 *  3. Read the trace file (open with `npx playwright show-trace`).
 *  4. Common browser-specific issues:
 *     - Firefox: CSS `backdrop-filter` not supported without a flag → visual only
 *     - WebKit/Safari: date-input format differences (YYYY-MM-DD vs MM/DD/YYYY)
 *     - Mobile: touch events, viewport meta, font-size scaling
 *  5. If a browser fails consistently but others pass, open a triage issue
 *     tagged `browser:<name>` and add a `test.skip` with a link to that issue.
 *
 * Closes #125, #126, #712
 */
export default defineConfig({
  testDir: "./e2e",
  // Exclude visual regression tests — those run under playwright.visual.config.ts
  testIgnore: ["**/visual/**"],
  timeout: 60_000,
  // Live Stellar testnet tests (tagged @testnet) are excluded from the default
  // run and only execute when E2E_TESTNET=1 (see .github/workflows/e2e-testnet-nightly.yml).
  grepInvert: process.env.E2E_TESTNET ? undefined : /@testnet/,
  retries: process.env.CI ? 2 : 0,
  // Limit parallel workers on CI to avoid flakiness from resource contention
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI
    ? [
        ["github"],
        ["html", { outputFolder: "playwright-report", open: "never" }],
        // JSON reporter lets the upload step enumerate failures by project
        ["json", { outputFile: "playwright-report/results.json" }],
      ]
    : "list",
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000",
    trace: "on-first-retry",
    // Capture screenshot and video on failure for easier CI debugging
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    // ── Desktop browsers (Issue #126 — cross-browser) ──────────────────────

    {
      /**
       * Chromium — Desktop Chrome
       * Primary browser; all new tests should pass here first.
       */
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      /**
       * Firefox — Desktop Firefox
       * Issue #126: triage tag `browser:firefox`
       * Known gap: CSS `backdrop-filter` is off by default (bug 1578503).
       * Functional tests should still pass; visual tests run separately.
       */
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      /**
       * WebKit — Desktop Safari
       * Issue #126: triage tag `browser:webkit`
       * Known gap: date/time input UI differs from Chrome; tests use .fill()
       * with ISO-format strings so this is handled.
       */
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },

    // ── Mobile viewports (Issue #125 — narrow touch viewports) ────────────

    {
      /**
       * Pixel 5 — Android Chrome (375 × 851, deviceScaleFactor 2.625)
       * Issue #125: triage tag `viewport:mobile-chrome`
       * Validates that touch targets are ≥ 44px and controls remain visible.
       */
      name: "mobile-chrome",
      use: { ...devices["Pixel 5"] },
    },
    {
      /**
       * iPhone 12 — iOS Safari (390 × 844, deviceScaleFactor 3)
       * Issue #125: triage tag `viewport:mobile-safari`
       * Validates iOS-specific layout (safe-area insets, tap highlights).
       */
      name: "mobile-safari",
      use: { ...devices["iPhone 12"] },
    },

    // ── Mobile viewport E2E projects (Issue #712 — send/claim flows) ──────

    {
      /**
       * iPhone SE viewport (375 × 812) on Chromium.
       * Issue #712: triage tag `viewport:mobile-375-chromium`
       * Covers send/claim flows and dashboard tap-target checks.
       */
      name: "mobile-375-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
      },
    },
    {
      /**
       * iPhone SE viewport (375 × 812) on WebKit.
       * Issue #712: triage tag `viewport:mobile-375-webkit`
       * Covers send/claim flows and dashboard tap-target checks.
       */
      name: "mobile-375-webkit",
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
      },
    },
    {
      /**
       * iPhone 14 viewport (390 × 844) on Chromium.
       * Issue #712: triage tag `viewport:mobile-390-chromium`
       * Covers send/claim flows and dashboard tap-target checks.
       */
      name: "mobile-390-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 3,
      },
    },
    {
      /**
       * iPhone 14 viewport (390 × 844) on WebKit.
       * Issue #712: triage tag `viewport:mobile-390-webkit`
       * Covers send/claim flows and dashboard tap-target checks.
       */
      name: "mobile-390-webkit",
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 3,
      },
    },
  ],
  // In CI the build has already run; seed the test DB, then start the
  // production server. Locally, reuse whatever is already running (dev or
  // prod) and seed the test DB first so the full gift journey spec
  // (create → Paystack/Stripe payment → claim) has deterministic fixtures.
  webServer: {
    command: process.env.CI
      ? "npm run db:seed:test && npm run start"
      : "npm run db:seed:test && npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // Pipe server output to the test runner so failures are easier to diagnose
    stdout: "pipe",
    stderr: "pipe",
  },
});
