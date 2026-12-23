/**
 * e2e: Login flow (phone OTP)
 *
 * Covers:
 *  1. Landing page renders a sign-in entry point
 *  2. User enters phone number → OTP is sent (mocked)
 *  3. User enters correct OTP → session is created, redirected to dashboard
 *  4. User enters wrong OTP → error message shown
 *  5. Unauthenticated access to /dashboard redirects to login
 */

import { test, expect, type Page } from "@playwright/test";

const TEST_PHONE = "+2348012345678";
const VALID_OTP = "123456";
const INVALID_OTP = "000000";

async function setupOtpMocks(page: Page, { otpValid = true } = {}) {
  // Mock OTP send endpoint
  await page.route("**/api/auth/send-otp", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true }),
    })
  );

  // Mock NextAuth credentials sign-in
  await page.route("**/api/auth/signin/credentials", (route) => {
    if (otpValid) {
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ url: "/dashboard" }),
      });
    } else {
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: "Invalid OTP. Please try again." }),
      });
    }
  });

  // Mock NextAuth session so the app considers the user logged in after redirect
  await page.route("**/api/auth/session", (route) => {
    if (otpValid) {
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: { id: "test-user-id", phone: TEST_PHONE },
          expires: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      });
    } else {
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({}),
      });
    }
  });
}

// ─── 1. Landing page has a sign-in entry point ────────────────────────────────
test("landing page renders sign-in entry point", async ({ page }) => {
  await page.goto("/");
  // Either a "Sign in" link/button or a phone input should be present
  const signInLocator = page
    .getByRole("link", { name: /sign in/i })
    .or(page.getByRole("button", { name: /sign in/i }))
    .or(page.getByRole("link", { name: /get started/i }))
    .or(page.getByRole("button", { name: /get started/i }));

  await expect(signInLocator.first()).toBeVisible();
});

// ─── 2. Phone number submission triggers OTP send ─────────────────────────────
test("entering phone number sends OTP", async ({ page }) => {
  await setupOtpMocks(page);

  let otpSendCalled = false;
  await page.route("**/api/auth/send-otp", (route) => {
    otpSendCalled = true;
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true }),
    });
  });

  await page.goto("/login");

  await page.getByRole("textbox", { name: /phone/i }).fill(TEST_PHONE);
  await page.getByRole("button", { name: /send otp|get code|continue/i }).click();

  await expect.poll(() => otpSendCalled, { timeout: 10_000 }).toBe(true);

  // OTP input step should now be visible
  await expect(page.getByRole("textbox", { name: /otp|code|verification/i })).toBeVisible({
    timeout: 10_000,
  });
});

// ─── 3. Valid OTP → redirect to dashboard ────────────────────────────────────
test("valid OTP redirects to dashboard", async ({ page }) => {
  await setupOtpMocks(page, { otpValid: true });

  await page.goto("/login");

  await page.getByRole("textbox", { name: /phone/i }).fill(TEST_PHONE);
  await page.getByRole("button", { name: /send otp|get code|continue/i }).click();

  await page.getByRole("textbox", { name: /otp|code|verification/i }).fill(VALID_OTP);
  await page.getByRole("button", { name: /verify|confirm|sign in|submit/i }).click();

  // Should land on dashboard after successful login
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
});

// ─── 4. Invalid OTP → error message ──────────────────────────────────────────
test("invalid OTP shows error message", async ({ page }) => {
  await setupOtpMocks(page, { otpValid: false });

  await page.goto("/login");

  await page.getByRole("textbox", { name: /phone/i }).fill(TEST_PHONE);
  await page.getByRole("button", { name: /send otp|get code|continue/i }).click();

  await page.getByRole("textbox", { name: /otp|code|verification/i }).fill(INVALID_OTP);
  await page.getByRole("button", { name: /verify|confirm|sign in|submit/i }).click();

  await expect(
    page.getByRole("alert").or(page.getByText(/invalid otp|incorrect|try again/i))
  ).toBeVisible({ timeout: 10_000 });
});

// ─── 5. Unauthenticated access to /dashboard redirects to login ───────────────
test("unauthenticated visit to /dashboard redirects to login", async ({ page }) => {
  // Return empty session so the app treats the user as logged out
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    })
  );

  await page.goto("/dashboard");

  // Should be redirected away from /dashboard
  await expect(page).not.toHaveURL(/\/dashboard/, { timeout: 10_000 });
});

// ─── WebAuthn (Issue #713) ────────────────────────────────────────────────────
// These tests exercise the passkey registration, login and counter-replay
// detection flows. WebAuthn endpoints are mocked so the suite is deterministic
// in CI (no real authenticator required).

const RP_ID = "lumigift.com";

interface WebAuthnMockState {
  registered: boolean;
  lastCounter: number;
  challengeConsumed: boolean;
  registrationChallenge: string;
  authenticationChallenge: string;
}

function createWebAuthnState(): WebAuthnMockState {
  return {
    registered: false,
    lastCounter: 0,
    challengeConsumed: false,
    registrationChallenge: "reg-challenge-1",
    authenticationChallenge: "auth-challenge-1",
  };
}

async function setupWebAuthnMocks(page: Page, state: WebAuthnMockState) {
  // Registration options
  await page.route("**/api/webauthn/register/options", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        challenge: state.registrationChallenge,
        rp: { id: RP_ID, name: "LumiGift" },
        user: { id: "dXNlci1pZA", name: TEST_PHONE, displayName: TEST_PHONE },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        timeout: 60_000,
        attestation: "none",
      }),
    })
  );

  // Registration verification (requires phone OTP confirmation)
  await page.route("**/api/webauthn/register/verify", (route) => {
    state.registered = true;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ verified: true }),
    });
  });

  // Authentication options
  await page.route("**/api/webauthn/login/options", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        challenge: state.authenticationChallenge,
        rpId: RP_ID,
        allowCredentials: state.registered
          ? [{ type: "public-key", id: "Y3JlZC1pZA" }]
          : [],
        timeout: 60_000,
      }),
    })
  );

  // Authentication verification with counter replay detection
  await page.route("**/api/webauthn/login/verify", (route) => {
    const body = route.request().postDataJSON() as { counter?: number } | null;
    const counter = body?.counter ?? 0;

    // Challenge is single-use: reject if already consumed
    if (state.challengeConsumed) {
      return route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: "Authentication failed" }),
      });
    }

    // Counter must strictly increase to detect cloned authenticators
    if (counter <= state.lastCounter) {
      return route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: "Authentication failed" }),
      });
    }

    state.lastCounter = counter;
    state.challengeConsumed = true;

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ verified: true, url: "/dashboard" }),
    });
  });

  // Session endpoint reflects registration/login state
  await page.route("**/api/auth/session", (route) => {
    if (state.registered && state.challengeConsumed) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: { id: "test-user-id", phone: TEST_PHONE },
          expires: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });
}

// ─── 6. WebAuthn registration flow ───────────────────────────────────────────
test("webauthn registration stores credential after OTP confirmation", async ({ page }) => {
  const state = createWebAuthnState();
  await setupWebAuthnMocks(page, state);

  let registerVerifyCalled = false;
  await page.route("**/api/webauthn/register/verify", (route) => {
    registerVerifyCalled = true;
    state.registered = true;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ verified: true }),
    });
  });

  await page.goto("/login");

  // Trigger passkey registration entry point
  const registerButton = page
    .getByRole("button", { name: /register passkey|create passkey|add passkey|set up passkey/i })
    .or(page.getByRole("link", { name: /register passkey|create passkey/i }));

  await expect(registerButton.first()).toBeVisible({ timeout: 10_000 });
  await registerButton.first().click();

  await expect.poll(() => registerVerifyCalled, { timeout: 10_000 }).toBe(true);
  expect(state.registered).toBe(true);
});

// ─── 7. WebAuthn passkey login flow ──────────────────────────────────────────
test("webauthn passkey login authenticates and redirects to dashboard", async ({ page }) => {
  const state = createWebAuthnState();
  state.registered = true;
  await setupWebAuthnMocks(page, state);

  await page.goto("/login");

  const loginButton = page
    .getByRole("button", { name: /sign in with passkey|use passkey|passkey/i })
    .or(page.getByRole("link", { name: /sign in with passkey|use passkey/i }));

  await expect(loginButton.first()).toBeVisible({ timeout: 10_000 });
  await loginButton.first().click();

  await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
});

// ─── 8. Counter replay detection ─────────────────────────────────────────────
test("webauthn rejects replayed assertion counter", async ({ page }) => {
  const state = createWebAuthnState();
  state.registered = true;
  state.lastCounter = 5;
  await setupWebAuthnMocks(page, state);

  // Simulate a replayed assertion with a stale counter
  const response = await page.request.post("/api/webauthn/login/verify", {
    data: { counter: 5, challenge: state.authenticationChallenge },
  });

  expect(response.status()).toBe(401);
  const body = await response.json();
  expect(body.error).toBe("Authentication failed");
  // Error must not leak internal details
  expect(JSON.stringify(body)).not.toMatch(/stack|trace|internal|sql|database/i);
});
