import { test, expect, type Page } from '@playwright/test';

/**
 * E2E tests for gift receipt PDF download (issue #716).
 *
 * Covers:
 *  - GET /api/v1/gifts/:id/receipt returns a PDF for the sender
 *  - Download button on the gift detail page triggers a PDF download
 *  - Download button in the sender dashboard row triggers a PDF download
 *  - PDF content includes gift ID, NGN & USDC amounts, sender, occasion,
 *    unlock date, Stellar TX hash and Lumigift branding
 */

const GIFT_ID = process.env.E2E_GIFT_ID ?? 'gift-e2e-001';
const SENDER_EMAIL = process.env.E2E_SENDER_EMAIL ?? 'sender@example.com';
const SENDER_PASSWORD = process.env.E2E_SENDER_PASSWORD ?? 'password123';

const EXPECTED = {
  giftId: GIFT_ID,
  sender: process.env.E2E_SENDER_NAME ?? 'Ada Lovelace',
  occasion: process.env.E2E_OCCASION ?? 'Birthday',
  unlockDate: process.env.E2E_UNLOCK_DATE ?? '2025-12-25',
  txHash:
    process.env.E2E_TX_HASH ??
    'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  ngnAmount: process.env.E2E_NGN_AMOUNT ?? '50,000',
  usdcAmount: process.env.E2E_USDC_AMOUNT ?? '30.00',
  branding: 'Lumigift',
};

async function loginAsSender(page: Page): Promise<void> {
  await page.goto('/login');

  const emailInput = page
    .getByLabel(/email/i)
    .or(page.locator('input[type="email"]'))
    .first();
  const passwordInput = page
    .getByLabel(/password/i)
    .or(page.locator('input[type="password"]'))
    .first();

  await emailInput.fill(SENDER_EMAIL);
  await passwordInput.fill(SENDER_PASSWORD);

  await page
    .getByRole('button', { name: /log ?in|sign ?in/i })
    .first()
    .click();

  await page.waitForURL((url) => !url.pathname.startsWith('/login'), {
    timeout: 15_000,
  });
}

/**
 * Extracts readable text from a PDF buffer.
 *
 * PDFs produced by the receipt service are tagged and contain uncompressed
 * text streams, so a lightweight extraction is sufficient for assertions.
 * Falls back to a latin1 decode of the raw bytes when no text operators are
 * found.
 */
function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString('latin1');
  const chunks: string[] = [];

  // Collect text inside PDF text-showing operators: (text) Tj and [(t) ...] TJ
  const tjRegex = /\((?:\\.|[^\\()])*\)\s*Tj/g;
  for (const match of raw.match(tjRegex) ?? []) {
    chunks.push(match.replace(/\)\s*Tj$/, '').replace(/^\(/, ''));
  }

  const tjArrayRegex = /\[((?:\((?:\\.|[^\\()])*\)|[^\]])*)\]\s*TJ/g;
  for (const match of raw.matchAll(tjArrayRegex)) {
    const inner = match[1] ?? '';
    const parts = inner.match(/\((?:\\.|[^\\()])*\)/g) ?? [];
    chunks.push(parts.map((p) => p.slice(1, -1)).join(''));
  }

  const unescape = (s: string) =>
    s
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .replace(/\\\\/g, '\\');

  const extracted = chunks.map(unescape).join(' ').trim();
  return extracted.length > 0 ? extracted : raw;
}

function assertReceiptContent(pdfText: string): void {
  const normalized = pdfText.replace(/\s+/g, ' ');

  expect(normalized, 'gift ID should appear in receipt').toContain(
    EXPECTED.giftId,
  );
  expect(normalized, 'sender name should appear in receipt').toContain(
    EXPECTED.sender,
  );
  expect(normalized, 'occasion should appear in receipt').toContain(
    EXPECTED.occasion,
  );
  expect(normalized, 'unlock date should appear in receipt').toContain(
    EXPECTED.unlockDate,
  );
  expect(normalized, 'Stellar TX hash should appear in receipt').toContain(
    EXPECTED.txHash,
  );
  expect(normalized, 'NGN amount should appear in receipt').toContain(
    EXPECTED.ngnAmount,
  );
  expect(normalized, 'USDC amount should appear in receipt').toContain(
    EXPECTED.usdcAmount,
  );
  expect(normalized, 'NGN currency code should appear in receipt').toMatch(
    /NGN|₦/,
  );
  expect(normalized, 'USDC currency code should appear in receipt').toContain(
    'USDC',
  );
  expect(normalized, 'Lumigift branding should appear in receipt').toContain(
    EXPECTED.branding,
  );
}

test.describe('Gift receipt PDF download', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsSender(page);
  });

  test('GET /api/v1/gifts/:id/receipt returns a PDF for the sender', async ({
    page,
  }) => {
    const response = await page.request.get(
      `/api/v1/gifts/${GIFT_ID}/receipt`,
    );

    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/pdf');
    expect(response.headers()['content-disposition'] ?? '').toMatch(
      /attachment|inline/,
    );

    const body = await response.body();
    expect(body.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    const text = extractPdfText(body);
    assertReceiptContent(text);
  });

  test('receipt endpoint rejects unauthenticated requests', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    const response = await page.request.get(
      `/api/v1/gifts/${GIFT_ID}/receipt`,
    );

    expect([401, 403]).toContain(response.status());
    await context.close();
  });

  test('download button on gift detail page triggers PDF download', async ({
    page,
  }) => {
    await page.goto(`/gifts/${GIFT_ID}`);

    const downloadButton = page
      .getByRole('link', { name: /download receipt|receipt pdf/i })
      .or(page.getByRole('button', { name: /download receipt|receipt pdf/i }))
      .first();

    await expect(downloadButton).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      downloadButton.click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);

    const path = await download.path();
    expect(path).toBeTruthy();

    const fs = await import('node:fs/promises');
    const buffer = await fs.readFile(path as string);

    expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    assertReceiptContent(extractPdfText(buffer));
  });

  test('download button in sender dashboard row triggers PDF download', async ({
    page,
  }) => {
    await page.goto('/dashboard');

    const row = page
      .locator('tr, [role="row"], li, article')
      .filter({ hasText: GIFT_ID })
      .first();

    await expect(row).toBeVisible();

    const downloadButton = row
      .getByRole('link', { name: /download receipt|receipt pdf/i })
      .or(row.getByRole('button', { name: /download receipt|receipt pdf/i }))
      .first();

    await expect(downloadButton).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      downloadButton.click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);

    const path = await download.path();
    expect(path).toBeTruthy();

    const fs = await import('node:fs/promises');
    const buffer = await fs.readFile(path as string);

    expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    assertReceiptContent(extractPdfText(buffer));
  });
});