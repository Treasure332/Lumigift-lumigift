import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockPaystackRefund = jest.fn();
const mockStripeRefund = jest.fn();
const mockCancelOnChain = jest.fn();
const mockSendEmail = jest.fn();
const mockSendSms = jest.fn();
const mockGiftRepository = {
  findById: jest.fn(),
  update: jest.fn(),
  updateStatus: jest.fn(),
};
const mockRefundRepository = {
  create: jest.fn(),
  findByReference: jest.fn(),
  update: jest.fn(),
};
const mockEscrowService = {
  isUsdcLocked: jest.fn(),
  cancel: jest.fn(),
};
const mockPaymentService = {
  refundPaystack: jest.fn(),
  refundStripe: jest.fn(),
};
const mockNotificationService = {
  sendEmail: jest.fn(),
  sendSms: jest.fn(),
};

jest.mock('@/server/services/payment.service', () => ({
  paymentService: mockPaymentService,
}));

jest.mock('@/server/services/escrow.service', () => ({
  escrowService: mockEscrowService,
}));

jest.mock('@/server/services/notification.service', () => ({
  notificationService: mockNotificationService,
}));

jest.mock('@/server/repositories/gift.repository', () => ({
  giftRepository: mockGiftRepository,
}));

jest.mock('@/server/repositories/refund.repository', () => ({
  refundRepository: mockRefundRepository,
}));

// Import after mocks are registered
import { cancellationService } from '@/server/services/cancellation.service';
import { webhookService } from '@/server/services/webhook.service';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type GiftStatus = 'pending_payment' | 'funded' | 'locked' | 'cancelled';
type PaymentMethod = 'paystack' | 'stripe';

interface GiftFixture {
  id: string;
  status: GiftStatus;
  payment_method: PaymentMethod;
  payment_reference: string;
  sender_id: string;
  sender_email: string;
  sender_phone: string;
  amount: number;
  currency: string;
  unlock_date: Date;
  refund_status: string | null;
  refund_reference: string | null;
  usdc_locked: boolean;
}

function makeGift(overrides: Partial<GiftFixture> = {}): GiftFixture {
  const unlockDate = new Date();
  unlockDate.setDate(unlockDate.getDate() + 7); // future unlock date

  return {
    id: 'gift_123',
    status: 'funded',
    payment_method: 'paystack',
    payment_reference: 'pay_ref_abc',
    sender_id: 'sender_1',
    sender_email: 'sender@example.com',
    sender_phone: '+2348000000000',
    amount: 50000,
    currency: 'NGN',
    unlock_date: unlockDate,
    refund_status: null,
    refund_reference: null,
    usdc_locked: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Cancellation refund flow (issue #717)', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockPaymentService.refundPaystack.mockResolvedValue({
      status: true,
      data: { reference: 'refund_paystack_001', status: 'pending' },
    });
    mockPaymentService.refundStripe.mockResolvedValue({
      id: 're_stripe_001',
      status: 'pending',
    });
    mockEscrowService.isUsdcLocked.mockResolvedValue(false);
    mockEscrowService.cancel.mockResolvedValue({ txHash: '0xdeadbeef' });
    mockNotificationService.sendEmail.mockResolvedValue({ ok: true });
    mockNotificationService.sendSms.mockResolvedValue({ ok: true });

    mockGiftRepository.update.mockImplementation(async (id: string, data: any) => ({
      ...makeGift(),
      id,
      ...data,
    }));
    mockGiftRepository.updateStatus.mockImplementation(async (id: string, status: string) => ({
      ...makeGift(),
      id,
      status,
    }));
    mockRefundRepository.create.mockImplementation(async (data: any) => ({
      id: 'refund_row_1',
      ...data,
    }));
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('refund initiation by gift state', () => {
    it.each<GiftStatus>(['pending_payment', 'funded', 'locked'])(
      'initiates a refund for a gift in %s state',
      async (status) => {
        const gift = makeGift({ status });
        mockGiftRepository.findById.mockResolvedValue(gift);

        const result = await cancellationService.cancelGift(gift.id, {
          reason: 'sender_requested',
        });

        expect(mockGiftRepository.findById).toHaveBeenCalledWith(gift.id);
        expect(mockPaymentService.refundPaystack).toHaveBeenCalledTimes(1);
        expect(mockPaymentService.refundPaystack).toHaveBeenCalledWith(
          expect.objectContaining({
            reference: gift.payment_reference,
            amount: gift.amount,
          }),
        );
        expect(result.refundInitiated).toBe(true);
      },
    );

    it.each<GiftStatus>(['cancelled'])(
      'does not initiate a refund for a gift already in %s state',
      async (status) => {
        const gift = makeGift({ status });
        mockGiftRepository.findById.mockResolvedValue(gift);

        await expect(
          cancellationService.cancelGift(gift.id, { reason: 'sender_requested' }),
        ).rejects.toThrow(/cannot be cancelled/i);

        expect(mockPaymentService.refundPaystack).not.toHaveBeenCalled();
        expect(mockPaymentService.refundStripe).not.toHaveBeenCalled();
      },
    );

    it('rejects cancellation after the unlock date', async () => {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 1);
      const gift = makeGift({ status: 'locked', unlock_date: pastDate });
      mockGiftRepository.findById.mockResolvedValue(gift);

      await expect(
        cancellationService.cancelGift(gift.id, { reason: 'sender_requested' }),
      ).rejects.toThrow(/unlock date/i);

      expect(mockPaymentService.refundPaystack).not.toHaveBeenCalled();
    });
  });

  describe('payment method routing', () => {
    it('calls Paystack refund API for paystack-funded gifts', async () => {
      const gift = makeGift({ payment_method: 'paystack', status: 'funded' });
      mockGiftRepository.findById.mockResolvedValue(gift);

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockPaymentService.refundPaystack).toHaveBeenCalledTimes(1);
      expect(mockPaymentService.refundStripe).not.toHaveBeenCalled();
    });

    it('calls Stripe refund API for stripe-funded gifts', async () => {
      const gift = makeGift({
        payment_method: 'stripe',
        payment_reference: 'pi_stripe_abc',
        currency: 'USD',
        status: 'funded',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockPaymentService.refundStripe).toHaveBeenCalledTimes(1);
      expect(mockPaymentService.refundStripe).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentIntentId: 'pi_stripe_abc',
          amount: gift.amount,
        }),
      );
      expect(mockPaymentService.refundPaystack).not.toHaveBeenCalled();
    });
  });

  describe('on-chain escrow cancellation', () => {
    it('calls escrow cancel on-chain BEFORE Paystack refund when USDC is locked', async () => {
      const gift = makeGift({ status: 'locked', usdc_locked: true });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockEscrowService.isUsdcLocked.mockResolvedValue(true);

      const callOrder: string[] = [];
      mockEscrowService.cancel.mockImplementation(async () => {
        callOrder.push('escrow.cancel');
        return { txHash: '0xdeadbeef' };
      });
      mockPaymentService.refundPaystack.mockImplementation(async () => {
        callOrder.push('paystack.refund');
        return { status: true, data: { reference: 'refund_paystack_001' } };
      });

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockEscrowService.cancel).toHaveBeenCalledTimes(1);
      expect(mockPaymentService.refundPaystack).toHaveBeenCalledTimes(1);
      expect(callOrder).toEqual(['escrow.cancel', 'paystack.refund']);
    });

    it('does not call escrow cancel when USDC is not locked', async () => {
      const gift = makeGift({ status: 'funded', usdc_locked: false });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockEscrowService.isUsdcLocked.mockResolvedValue(false);

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockEscrowService.cancel).not.toHaveBeenCalled();
      expect(mockPaymentService.refundPaystack).toHaveBeenCalledTimes(1);
    });

    it('aborts the refund if on-chain escrow cancel fails', async () => {
      const gift = makeGift({ status: 'locked', usdc_locked: true });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockEscrowService.isUsdcLocked.mockResolvedValue(true);
      mockEscrowService.cancel.mockRejectedValue(new Error('tx reverted'));

      await expect(
        cancellationService.cancelGift(gift.id, { reason: 'sender_requested' }),
      ).rejects.toThrow(/tx reverted/);

      expect(mockPaymentService.refundPaystack).not.toHaveBeenCalled();
      expect(mockGiftRepository.updateStatus).not.toHaveBeenCalledWith(
        gift.id,
        'cancelled',
      );
    });
  });

  describe('refund persistence', () => {
    it('persists refund_status and refund_reference on the gift record', async () => {
      const gift = makeGift({ status: 'funded', payment_method: 'paystack' });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockPaymentService.refundPaystack.mockResolvedValue({
        status: true,
        data: { reference: 'refund_paystack_001', status: 'pending' },
      });

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({
          refund_status: 'pending',
          refund_reference: 'refund_paystack_001',
        }),
      );
    });

    it('persists refund_reference returned by Stripe', async () => {
      const gift = makeGift({
        status: 'funded',
        payment_method: 'stripe',
        payment_reference: 'pi_stripe_abc',
        currency: 'USD',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockPaymentService.refundStripe.mockResolvedValue({
        id: 're_stripe_001',
        status: 'pending',
      });

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({
          refund_status: 'pending',
          refund_reference: 're_stripe_001',
        }),
      );
    });

    it('records a refund row for auditability', async () => {
      const gift = makeGift({ status: 'funded' });
      mockGiftRepository.findById.mockResolvedValue(gift);

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockRefundRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          gift_id: gift.id,
          reference: 'refund_paystack_001',
          status: 'pending',
          provider: 'paystack',
        }),
      );
    });
  });

  describe('sender notification', () => {
    it('notifies the sender via email and SMS when the refund is initiated', async () => {
      const gift = makeGift({ status: 'funded' });
      mockGiftRepository.findById.mockResolvedValue(gift);

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(mockNotificationService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: gift.sender_email,
          template: expect.stringMatching(/refund/i),
        }),
      );
      expect(mockNotificationService.sendSms).toHaveBeenCalledWith(
        expect.objectContaining({
          to: gift.sender_phone,
          template: expect.stringMatching(/refund/i),
        }),
      );
    });

    it('does not notify the sender when the refund initiation fails', async () => {
      const gift = makeGift({ status: 'funded' });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockPaymentService.refundPaystack.mockRejectedValue(
        new Error('paystack unavailable'),
      );

      await expect(
        cancellationService.cancelGift(gift.id, { reason: 'sender_requested' }),
      ).rejects.toThrow(/paystack unavailable/);

      expect(mockNotificationService.sendEmail).not.toHaveBeenCalled();
      expect(mockNotificationService.sendSms).not.toHaveBeenCalled();
    });
  });

  describe('webhook confirmation', () => {
    it('marks the gift as cancelled and refund_status as completed when the refund webhook arrives', async () => {
      const gift = makeGift({
        status: 'funded',
        refund_status: 'pending',
        refund_reference: 'refund_paystack_001',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_1',
        gift_id: gift.id,
        reference: 'refund_paystack_001',
        status: 'pending',
        provider: 'paystack',
      });

      await webhookService.handlePaystackWebhook({
        event: 'refund.processed',
        data: {
          reference: 'refund_paystack_001',
          status: 'processed',
          amount: gift.amount,
        },
      });

      expect(mockRefundRepository.findByReference).toHaveBeenCalledWith(
        'refund_paystack_001',
      );
      expect(mockRefundRepository.update).toHaveBeenCalledWith(
        'refund_row_1',
        expect.objectContaining({ status: 'completed' }),
      );
      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({ refund_status: 'completed' }),
      );
      expect(mockGiftRepository.updateStatus).toHaveBeenCalledWith(
        gift.id,
        'cancelled',
      );
    });

    it('marks the gift as cancelled when a Stripe refund webhook arrives', async () => {
      const gift = makeGift({
        status: 'funded',
        payment_method: 'stripe',
        payment_reference: 'pi_stripe_abc',
        currency: 'USD',
        refund_status: 'pending',
        refund_reference: 're_stripe_001',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_2',
        gift_id: gift.id,
        reference: 're_stripe_001',
        status: 'pending',
        provider: 'stripe',
      });

      await webhookService.handleStripeWebhook({
        type: 'charge.refunded',
        data: {
          object: {
            id: 're_stripe_001',
            status: 'succeeded',
            amount: gift.amount,
          },
        },
      });

      expect(mockRefundRepository.update).toHaveBeenCalledWith(
        'refund_row_2',
        expect.objectContaining({ status: 'completed' }),
      );
      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({ refund_status: 'completed' }),
      );
      expect(mockGiftRepository.updateStatus).toHaveBeenCalledWith(
        gift.id,
        'cancelled',
      );
    });

    it('marks refund_status as failed and keeps the gift uncancelled when the refund webhook reports failure', async () => {
      const gift = makeGift({
        status: 'funded',
        refund_status: 'pending',
        refund_reference: 'refund_paystack_001',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_1',
        gift_id: gift.id,
        reference: 'refund_paystack_001',
        status: 'pending',
        provider: 'paystack',
      });

      await webhookService.handlePaystackWebhook({
        event: 'refund.failed',
        data: {
          reference: 'refund_paystack_001',
          status: 'failed',
        },
      });

      expect(mockRefundRepository.update).toHaveBeenCalledWith(
        'refund_row_1',
        expect.objectContaining({ status: 'failed' }),
      );
      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({ refund_status: 'failed' }),
      );
      expect(mockGiftRepository.updateStatus).not.toHaveBeenCalledWith(
        gift.id,
        'cancelled',
      );
    });

    it('notifies the sender once the refund is confirmed via webhook', async () => {
      const gift = makeGift({
        status: 'funded',
        refund_status: 'pending',
        refund_reference: 'refund_paystack_001',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_1',
        gift_id: gift.id,
        reference: 'refund_paystack_001',
        status: 'pending',
        provider: 'paystack',
      });

      await webhookService.handlePaystackWebhook({
        event: 'refund.processed',
        data: {
          reference: 'refund_paystack_001',
          status: 'processed',
        },
      });

      expect(mockNotificationService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: gift.sender_email,
          template: expect.stringMatching(/refund.*completed|refund.*confirmed/i),
        }),
      );
    });

    it('is idempotent when the same refund webhook is delivered twice', async () => {
      const gift = makeGift({
        status: 'funded',
        refund_status: 'pending',
        refund_reference: 'refund_paystack_001',
      });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_1',
        gift_id: gift.id,
        reference: 'refund_paystack_001',
        status: 'pending',
        provider: 'paystack',
      });

      const payload = {
        event: 'refund.processed',
        data: { reference: 'refund_paystack_001', status: 'processed' },
      };

      await webhookService.handlePaystackWebhook(payload);

      // Simulate the refund already being completed on the second delivery
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_1',
        gift_id: gift.id,
        reference: 'refund_paystack_001',
        status: 'completed',
        provider: 'paystack',
      });

      await webhookService.handlePaystackWebhook(payload);

      expect(mockGiftRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(mockGiftRepository.updateStatus).toHaveBeenCalledWith(
        gift.id,
        'cancelled',
      );
    });
  });

  describe('end-to-end flow', () => {
    it('runs the full flow: cancel -> escrow cancel -> refund initiated -> webhook -> cancelled', async () => {
      const gift = makeGift({ status: 'locked', usdc_locked: true });
      mockGiftRepository.findById.mockResolvedValue(gift);
      mockEscrowService.isUsdcLocked.mockResolvedValue(true);

      const callOrder: string[] = [];
      mockEscrowService.cancel.mockImplementation(async () => {
        callOrder.push('escrow.cancel');
        return { txHash: '0xdeadbeef' };
      });
      mockPaymentService.refundPaystack.mockImplementation(async () => {
        callOrder.push('paystack.refund');
        return { status: true, data: { reference: 'refund_paystack_001' } };
      });

      await cancellationService.cancelGift(gift.id, { reason: 'sender_requested' });

      expect(callOrder).toEqual(['escrow.cancel', 'paystack.refund']);
      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({
          refund_status: 'pending',
          refund_reference: 'refund_paystack_001',
        }),
      );

      // Webhook confirms the refund
      mockRefundRepository.findByReference.mockResolvedValue({
        id: 'refund_row_1',
        gift_id: gift.id,
        reference: 'refund_paystack_001',
        status: 'pending',
        provider: 'paystack',
      });

      await webhookService.handlePaystackWebhook({
        event: 'refund.processed',
        data: { reference: 'refund_paystack_001', status: 'processed' },
      });

      expect(mockGiftRepository.update).toHaveBeenCalledWith(
        gift.id,
        expect.objectContaining({ refund_status: 'completed' }),
      );
      expect(mockGiftRepository.updateStatus).toHaveBeenCalledWith(
        gift.id,
        'cancelled',
      );
      expect(mockNotificationService.sendEmail).toHaveBeenCalled();
      expect(mockNotificationService.sendSms).toHaveBeenCalled();
    });
  });
});