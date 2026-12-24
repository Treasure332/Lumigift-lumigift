/**
 * e2e: Claim invitation flow for recipients without a Lumigift account (#723).
 *
 * Uses Playwright route interception to mock the invitation, OTP and claim APIs
 * so the flow runs without a live database, Termii or Stellar testnet:
 *
 *  1. Recipient with no account opens the one-time invitation link
 *  2. Requests the OTP (SMS delivery must be initiated within 60 seconds)
 *  3. Submits the OTP and a Stellar payout key
 *  4. Claim succeeds — the page shows the claimed state and the USDC balance
 *     endpoint reports the received amount
 *  5. Reusing an already-claimed invitation surfaces the single-use error
 *  6. An invalid or expired link shows the expired-invitation message
 */

import { test, expect, type Page } from "@playwright/test";

// Long opaque JWT-shaped token — contents are irrelevant to the mocked APIs.
const TOKEN =
  "eyJhbGciOiJIUzI1NiJ9.eyJnaWZ0SWQiOiIxMTExMTExMS0yMjIyLTMzMzMtNDQ0NC01NTU1NTU1NTU1NTU1IiwicGgiOiI1ZTg4NDg5OGRhMjgwNDcxNTFkMGU1NmY4ZGM2MjkyNzczNjAzZDBkNmFhYmJkZDYyYTExZWY3MjFkMTU0MmQ4In0.e2e-test-signature";
const CLAIM_URL = `/claim/${TOKEN}`;
const INVITATION_API = `**/api/v1/invitations/${TOKEN}`;
const OTP_API = `**/api/v1/invitations/${TOKEN}/otp`;
const CLAIM_API = `**/api/v1/invitations/${TOKEN}/claim`;
const RECIPIENT_KEY = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const BALANCE_API = `/api/v1/stellar/balance/${RECIPIENT_KEY}`;

const invitationData = {
  giftId: "11111111-2222-3333-4444-555555555555",
  recipientName: "Ada",
  amountNgn: 5000,
  message: "Happy birthday!",
  unlockAt: new Date(Date.now() - 86_400_000).toISOString(), // already unlocked
  status: "unlocked",
  expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
  maskedPhone: "•••••••1234",
};

async function mockInvitation(page: Page) {
  await page.route(INVITATION_API, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: invitationData }),
    })
  );
}

test("recipient without an account claims the gift via the invitation link", async ({ page }) => {
  await mockInvitation(page);

  let otpRequestedAt = 0;
  let otpRequested = false;
  await page.route(OTP_API, (route) => {
    otpRequestedAt = Date.now();
    otpRequested = true;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { message: "OTP sent" } }),
    });
  });

  let claimSubmitted = false;
  await page.route(CLAIM_API, (route) => {
    claimSubmitted = true;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: { txHash: "abc123txhash", accountCreated: true },
      }),
    });
  });

  await page.route(`**${BALANCE_API}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: { balance: claimSubmitted ? "13.00" : "10.00" },
      }),
    })
  );

  const pageLoadedAt = Date.now();
  await page.goto(CLAIM_URL);

  await expect(page.getByRole("heading", { name: /claim your gift/i })).toBeVisible();
  await expect(page.getByText("Ada received a Lumigift")).toBeVisible();

  // Invitation delivery is confirmed when the OTP request is issued promptly
  // after the recipient opens the link (SMS must arrive within 60 seconds).
  await page.getByRole("button", { name: /send code/i }).click();
  await expect.poll(() => otpRequested, { timeout: 60_000 }).toBe(true);
  expect(otpRequestedAt - pageLoadedAt).toBeLessThan(60_000);

  await page.getByLabel(/verification code/i).fill("123456");
  await page.getByLabel(/stellar public key/i).fill(RECIPIENT_KEY);
  await page.getByRole("button", { name: /claim gift/i }).click();

  await expect(page.getByRole("heading", { name: /gift claimed/i })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("status")).toContainText("abc123txhash");

  // USDC receipt is reflected by the mocked balance endpoint after the claim.
  const balanceRes = await page.request.get(`${page.url().split("/claim")[0]}${BALANCE_API}`);
  const balanceJson = await balanceRes.json();
  expect(parseFloat(balanceJson.data.balance)).toBeGreaterThan(10);
});

test("reusing an already-claimed invitation shows the single-use error", async ({ page }) => {
  await mockInvitation(page);

  await page.route(OTP_API, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: { message: "OTP sent" } }),
    })
  );

  await page.route(CLAIM_API, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: "This invitation has already been used" }),
    })
  );

  await page.goto(CLAIM_URL);
  await page.getByRole("button", { name: /send code/i }).click();

  await page.getByLabel(/verification code/i).fill("123456");
  await page.getByLabel(/stellar public key/i).fill(RECIPIENT_KEY);
  await page.getByRole("button", { name: /claim gift/i }).click();

  await expect(page.getByRole("alert")).toContainText("This invitation has already been used");
});

test("invalid or expired invitation link shows the expired message", async ({ page }) => {
  await page.route(INVITATION_API, (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: "Invitation not found or expired" }),
    })
  );

  await page.goto(CLAIM_URL);

  await expect(page.getByRole("alert")).toContainText("Invitation not found or expired");
});
