/**
 * @jest-environment node
 */

import crypto from 'crypto';
import { NextRequest } from 'next/server';

// ---------------------------------------------------------------------------
// Test database configuration (real CI Postgres container)
// ---------------------------------------------------------------------------
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  throw new Error(
    'TEST_DATABASE_URL must be set to run webhook integration tests against the CI Postgres container.'
  );
}

// Point the application at the test database before any modules are loaded.
process.env.DATABASE_URL = TEST_DATABASE_URL;

// Webhook secrets used to sign payloads in tests.
const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY || 'sk_test_paystack_webhook_secret';
const STRIPE_WEBHOOK_SECRET =
  process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test_stripe_webhook_secret';

process.env.PAYSTACK_SECRET_KEY = PAYSTACK_SECRET;
process.env.STRIPE_WEBHOOK_SECRET = STRIPE_WEBHOOK_SECRET;

// ---------------------------------------------------------------------------
// Route handlers under test
// ---------------------------------------------------------------------------
import { POST as paystackWebhookPOST } from '../webhooks/paystack/route';
import { POST as stripeWebhookPOST } from '../webhooks/stripe/route';

// ---------------------------------------------------------------------------
// Database helpers
// ---------------------------------------------------------------------------
import { prisma } from '@/lib/prisma';

// ---------------------------------------------------------------------------
// Signature helpers
// ---------------------------------------------------------------------------
function signPaystack(payload: string, secret: string = PAYSTACK_SECRET): string {
  return crypto.createHmac('sha512', secret).update(payload).digest('hex');
}

function signStripe(payload: string, secret: string = STRIPE_WEBHOOK_SECRET): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signedPayload = `${timestamp}.${payload}`;
  const signature = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

// ---------------------------------------------------------------------------
// Request builders
// ---------------------------------------------------------------------------
function buildPaystackRequest(payload: Record<string, unknown>, signature?: string): NextRequest {
  const body = JSON.stringify(payload);
  const sig = signature ?? signPaystack(body);
  return new NextRequest('http://localhost:3000/api/v1/payments/webhooks/paystack', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-paystack-signature': sig,
    },
    body,
  });
}

function buildStripeRequest(payload: Record<string, unknown>, signature?: string): NextRequest {
  const body = JSON.stringify(payload);
  const sig = signature ?? signStripe(body);
  return new NextRequest('http://localhost:3000/api/v1/payments/webhooks/stripe', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': sig,
    },
    body,
  });
}

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------
interface SeededFixture {
  userId: string;
  giftId: string;
  paymentReference: string;
  paymentIntentId: string;
}

async function seedFixture(overrides: Partial<SeededFixture> = {}): Promise<SeededFixture> {
  const unique = crypto.randomBytes(6).toString('hex');
  const paymentReference = overrides.paymentReference ?? `paystack_ref_${unique}`;
  const paymentIntentId = overrides.paymentIntentId ?? `pi_test_${unique}`;

  const user = await prisma.user.create({
    data: {
      email: `webhook-test-${unique}@example.com`,
      name: `Webhook Test User ${unique}`,
      passwordHash: 'not-a-real-hash',
    },
  });

  const gift = await prisma.gift.create({
    data: {
      userId: user.id,
      title: `Test Gift ${unique}`,
      amount: 5000,
      currency: 'NGN',
      status: 'PENDING',
      paymentReference,
      paymentIntentId,
    },
  });

  return {
    userId: user.id,
    giftId: gift.id,
    paymentReference,
    paymentIntentId,
  };
}

async function cleanupFixture(fixture: SeededFixture): Promise<void> {
  await prisma.auditLog.deleteMany({ where: { userId: fixture.userId } });
  await prisma.notification.deleteMany({ where: { userId: fixture.userId } });
  await prisma.gift.deleteMany({ where: { id: fixture.giftId } });
  await prisma.user.deleteMany({ where: { id: fixture.userId } });
}

// ---------------------------------------------------------------------------
// Paystack payload builders
// ---------------------------------------------------------------------------
function paystackChargeSuccessPayload(fixture: SeededFixture) {
  return {
    event: 'charge.success',
    data: {
      id: Math.floor(Math.random() * 1_000_000_000),
      domain: 'test',
      status: 'success',
      reference: fixture.paymentReference,
      amount: 500000,
      message: 'Successful',
      gateway_response: 'Successful',
      paid_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      channel: 'card',
      currency: 'NGN',
      ip_address: '127.0.0.1',
      metadata: {
        giftId: fixture.giftId,
        userId: fixture.userId,
      },
      customer: {
        id: 123456,
        email: `webhook-test-${fixture.userId}@example.com`,
      },
    },
  };
}

function paystackChargeFailedPayload(fixture: SeededFixture) {
  return {
    event: 'charge.failed',
    data: {
      id: Math.floor(Math.random() * 1_000_000_000),
      domain: 'test',
      status: 'failed',
      reference: fixture.paymentReference,
      amount: 500000,
      message: 'Declined',
      gateway_response: 'Insufficient Funds',
      paid_at: null,
      created_at: new Date().toISOString(),
      channel: 'card',
      currency: 'NGN',
      metadata: {
        giftId: fixture.giftId,
        userId: fixture.userId,
      },
      customer: {
        id: 123456,
        email: `webhook-test-${fixture.userId}@example.com`,
      },
    },
  };
}

function paystackRefundProcessedPayload(fixture: SeededFixture) {
  return {
    event: 'refund.processed',
    data: {
      id: Math.floor(Math.random() * 1_000_000_000),
      domain: 'test',
      status: 'processed',
      reference: fixture.paymentReference,
      amount: 500000,
      currency: 'NGN',
      transaction_reference: fixture.paymentReference,
      refunded_at: new Date().toISOString(),
      metadata: {
        giftId: fixture.giftId,
        userId: fixture.userId,
      },
      customer: {
        id: 123456,
        email: `webhook-test-${fixture.userId}@example.com`,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Stripe payload builders
// ---------------------------------------------------------------------------
function stripePaymentIntentSucceededPayload(fixture: SeededFixture) {
  return {
    id: `evt_test_${crypto.randomBytes(6).toString('hex')}`,
    object: 'event',
    type: 'payment_intent.succeeded',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: fixture.paymentIntentId,
        object: 'payment_intent',
        amount: 5000,
        currency: 'ngn',
        status: 'succeeded',
        metadata: {
          giftId: fixture.giftId,
          userId: fixture.userId,
        },
      },
    },
  };
}

function stripePaymentIntentFailedPayload(fixture: SeededFixture) {
  return {
    id: `evt_test_${crypto.randomBytes(6).toString('hex')}`,
    object: 'event',
    type: 'payment_intent.payment_failed',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: fixture.paymentIntentId,
        object: 'payment_intent',
        amount: 5000,
        currency: 'ngn',
        status: 'requires_payment_method',
        last_payment_error: {
          message: 'Your card was declined.',
          code: 'card_declined',
        },
        metadata: {
          giftId: fixture.giftId,
          userId: fixture.userId,
        },
      },
    },
  };
}

function stripeChargeRefundedPayload(fixture: SeededFixture) {
  return {
    id: `evt_test_${crypto.randomBytes(6).toString('hex')}`,
    object: 'event',
    type: 'charge.refunded',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: `ch_test_${crypto.randomBytes(6).toString('hex')}`,
        object: 'charge',
        amount: 5000,
        amount_refunded: 5000,
        currency: 'ngn',
        refunded: true,
        payment_intent: fixture.paymentIntentId,
        metadata: {
          giftId: fixture.giftId,
          userId: fixture.userId,
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Shared assertions
// ---------------------------------------------------------------------------
async function expectGiftStatus(giftId: string, expectedStatus: string): Promise<void> {
  const gift = await prisma.gift.findUnique({ where: { id: giftId } });
  expect(gift).not.toBeNull();
  expect(gift?.status).toBe(expectedStatus);
}

async function expectNotificationCreated(userId: string): Promise<void> {
  const notifications = await prisma.notification.findMany({ where: { userId } });
  expect(notifications.length).toBeGreaterThan(0);
}

async function expectAuditLogCreated(userId: string): Promise<void> {
  const logs = await prisma.auditLog.findMany({ where: { userId } });
  expect(logs.length).toBeGreaterThan(0);
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------
describe('Payment webhook integration tests', () => {
  let fixture: SeededFixture;

  beforeEach(async () => {
    fixture = await seedFixture();
  });

  afterEach(async () => {
    await cleanupFixture(fixture);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('Paystack webhooks', () => {
    it('handles charge.success: updates gift status, creates notification and audit log', async () => {
      const payload = paystackChargeSuccessPayload(fixture);
      const request = buildPaystackRequest(payload);

      const response = await paystackWebhookPOST(request);

      expect(response.status).toBe(200);
      await expectGiftStatus(fixture.giftId, 'COMPLETED');
      await expectNotificationCreated(fixture.userId);
      await expectAuditLogCreated(fixture.userId);
    });

    it('handles charge.failed: updates gift status, creates notification and audit log', async () => {
      const payload = paystackChargeFailedPayload(fixture);
      const request = buildPaystackRequest(payload);

      const response = await paystackWebhookPOST(request);

      expect(response.status).toBe(200);
      await expectGiftStatus(fixture.giftId, 'FAILED');
      await expectNotificationCreated(fixture.userId);
      await expectAuditLogCreated(fixture.userId);
    });

    it('handles refund.processed: updates gift status, creates notification and audit log', async () => {
      // Move gift into a completed state first so refund transitions are meaningful.
      await prisma.gift.update({
        where: { id: fixture.giftId },
        data: { status: 'COMPLETED' },
      });

      const payload = paystackRefundProcessedPayload(fixture);
      const request = buildPaystackRequest(payload);

      const response = await paystackWebhookPOST(request);

      expect(response.status).toBe(200);
      await expectGiftStatus(fixture.giftId, 'REFUNDED');
      await expectNotificationCreated(fixture.userId);
      await expectAuditLogCreated(fixture.userId);
    });

    it('is idempotent when a charge.success event is replayed', async () => {
      const payload = paystackChargeSuccessPayload(fixture);

      const firstResponse = await paystackWebhookPOST(buildPaystackRequest(payload));
      expect(firstResponse.status).toBe(200);

      const notificationsAfterFirst = await prisma.notification.count({
        where: { userId: fixture.userId },
      });
      const auditLogsAfterFirst = await prisma.auditLog.count({
        where: { userId: fixture.userId },
      });

      // Replay the exact same event payload.
      const secondResponse = await paystackWebhookPOST(buildPaystackRequest(payload));
      expect([200, 409]).toContain(secondResponse.status);

      await expectGiftStatus(fixture.giftId, 'COMPLETED');

      const notificationsAfterReplay = await prisma.notification.count({
        where: { userId: fixture.userId },
      });
      const auditLogsAfterReplay = await prisma.auditLog.count({
        where: { userId: fixture.userId },
      });

      // Replay must not duplicate side effects.
      expect(notificationsAfterReplay).toBe(notificationsAfterFirst);
      expect(auditLogsAfterReplay).toBe(auditLogsAfterFirst);
    });

    it('rejects requests with an invalid HMAC signature with 401', async () => {
      const payload = paystackChargeSuccessPayload(fixture);
      const request = buildPaystackRequest(payload, 'invalid-signature');

      const response = await paystackWebhookPOST(request);

      expect(response.status).toBe(401);
      // Gift must remain untouched after a rejected webhook.
      await expectGiftStatus(fixture.giftId, 'PENDING');
    });
  });

  describe('Stripe webhooks', () => {
    it('handles payment_intent.succeeded: updates gift status, creates notification and audit log', async () => {
      const payload = stripePaymentIntentSucceededPayload(fixture);
      const request = buildStripeRequest(payload);

      const response = await stripeWebhookPOST(request);

      expect(response.status).toBe(200);
      await expectGiftStatus(fixture.giftId, 'COMPLETED');
      await expectNotificationCreated(fixture.userId);
      await expectAuditLogCreated(fixture.userId);
    });

    it('handles payment_intent.payment_failed: updates gift status, creates notification and audit log', async () => {
      const payload = stripePaymentIntentFailedPayload(fixture);
      const request = buildStripeRequest(payload);

      const response = await stripeWebhookPOST(request);

      expect(response.status).toBe(200);
      await expectGiftStatus(fixture.giftId, 'FAILED');
      await expectNotificationCreated(fixture.userId);
      await expectAuditLogCreated(fixture.userId);
    });

    it('handles charge.refunded: updates gift status, creates notification and audit log', async () => {
      await prisma.gift.update({
        where: { id: fixture.giftId },
        data: { status: 'COMPLETED' },
      });

      const payload = stripeChargeRefundedPayload(fixture);
      const request = buildStripeRequest(payload);

      const response = await stripeWebhookPOST(request);

      expect(response.status).toBe(200);
      await expectGiftStatus(fixture.giftId, 'REFUNDED');
      await expectNotificationCreated(fixture.userId);
      await expectAuditLogCreated(fixture.userId);
    });

    it('rejects requests with an invalid Stripe signature with 401', async () => {
      const payload = stripePaymentIntentSucceededPayload(fixture);
      const request = buildStripeRequest(payload, 't=1234567890,v1=invalid');

      const response = await stripeWebhookPOST(request);

      expect(response.status).toBe(401);
      await expectGiftStatus(fixture.giftId, 'PENDING');
    });
  });
});