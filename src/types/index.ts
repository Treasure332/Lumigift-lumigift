// ─── User ─────────────────────────────────────────────────────────────────────
export type AccountType = "personal" | "business";

export interface User {
  id: string;
  phone: string;
  displayName: string;
  accountType: AccountType;
  email?: string;
  avatarUrl?: string;
  stellarPublicKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Gift ─────────────────────────────────────────────────────────────────────
export type GiftStatus =
  | "draft"
  | "pending_payment"
  | "funded"
  | "locked"
  | "unlocked"
  | "claimed"
  | "expired_pending_refund"
  | "expired"
  | "cancelled";

/** Recipient's reaction to a claimed gift (issue #343). */
export interface GiftReactionSummary {
  emoji: string;
  message?: string;
  createdAt: Date;
}

export interface Gift {
  id: string;
  senderId: string;
  /** SHA-256 hex digest of the E.164 recipient phone number. Plaintext is never persisted. */
  recipientPhoneHash: string;
  recipientName: string;
  recipientEmail?: string;
  amountNgn: number;
  amountUsdc: string; // on-chain amount as string to preserve precision
  /** Currency actually charged: "ngn" (Paystack) or "usd"/"gbp"/"eur" (Stripe). Issue #527. */
  paymentCurrency?: string;
  /** Amount charged in paymentCurrency major units, locked at order creation. Issue #527. */
  paymentAmount?: number;
  message?: string;
  mediaUrl?: string;
  /** Background theme id selected in the gift wizard (see lib/giftThemes). */
  themeId?: string;
  /** Occasion the gift was created for (see lib/giftTemplates). */
  occasion?: string;
  unlockAt: Date;
  status: GiftStatus;
  contractId?: string; // Soroban escrow contract instance
  stellarTxHash?: string; // funding transaction hash
  claimTxHash?: string; // claim transaction hash
  cancelledAt?: Date; // set when the sender cancels the gift
  refundStatus?: RefundStatus; // refund progress after cancellation
  reaction?: GiftReactionSummary; // recipient's thank-you reaction (issue #343)
  reactionCount?: number;
  createdAt: Date;
  updatedAt: Date;
  /** Soft-delete timestamp. NULL = active. Set by softDeleteGift(). */
  deletedAt?: Date;
}

export interface PublicDiscoveryGift {
  type: "gift";
  amountNgn: number;
  unlockAt: string;
  themeId: string | null;
}

export interface PublicDiscoveryWishlist {
  type: "wishlist";
  slug: string;
  targetAmountNgn: number;
  unlockAt: string;
}

export type PublicDiscoveryItem = PublicDiscoveryGift | PublicDiscoveryWishlist;

/**
 * Refund progress for a cancelled gift.
 * - `not_required` : the gift was cancelled before any payment was captured.
 * - `pending`      : refund requested from the payment provider, not yet settled.
 * - `processed`    : the provider confirmed the refund.
 * - `failed`       : the provider rejected the refund — support must follow up.
 */
export type RefundStatus = "not_required" | "pending" | "processed" | "failed";

// ─── Payment ──────────────────────────────────────────────────────────────────
export type PaymentProvider = "paystack" | "stripe";
export type PaymentStatus = "pending" | "success" | "failed" | "refunded";

export interface Payment {
  id: string;
  giftId: string;
  provider: PaymentProvider;
  providerReference: string;
  amountNgn: number;
  status: PaymentStatus;
  createdAt: Date;
}

// ─── Notification ─────────────────────────────────────────────────────────────
export type NotificationType =
  | "gift_received"
  | "gift_unlocked"
  | "gift_claimed"
  | "otp"
  | "new_device_login"
  | "suspicious_login_reported";

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  read: boolean;
  createdAt: Date;
}

// ─── Notification Preferences ─────────────────────────────────────────────────

/** Supported delivery channels for notifications. */
export type NotificationChannel = "sms" | "email" | "push";

/**
 * Notification categories.
 * - `security`  : Mandatory. Always delivered regardless of user preferences
 *                 (OTP codes, suspicious-login alerts, etc.).
 * - `lifecycle` : Transactional messages tied to gift lifecycle events.
 * - `marketing` : Promotional and engagement messages. Off by default.
 */
export type NotificationCategory = "security" | "lifecycle" | "marketing";

/** A single channel × category preference entry. */
export interface NotificationPreferenceEntry {
  channel: NotificationChannel;
  category: NotificationCategory;
  /** Whether the user has opted in to this channel + category combination. */
  enabled: boolean;
}

/**
 * Full notification preference set for a user.
 *
 * Note: `security` category entries are enforced as always-on by the
 * application layer and cannot be disabled by the user.
 */
export interface NotificationPreferences {
  userId: string;
  preferences: NotificationPreferenceEntry[];
  /** Timestamp of the most recent preference change for this user. */
  updatedAt: Date;
}

// ─── API Responses ────────────────────────────────────────────────────────────
export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiError {
  success: false;
  error: string;
  /** Stable machine-readable error code — see ERROR_CODES in src/server/errors.ts. */
  code?: string;
  /** Echoes the x-correlation-id header so clients can reference a specific request. */
  requestId?: string;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

// ─── Moderation (#149) ────────────────────────────────────────────────────────
export type ModerationAction = "approved" | "removed" | "warned" | "cancelled" | "banned";
export type ModerationStatus = "pending" | "resolved";

export interface MessageReport {
  id: string;
  giftId: string;
  reporterId: string;
  reason: string;
  status: ModerationStatus;
  action?: ModerationAction;
  createdAt: Date;
  resolvedAt?: Date;
}

// ─── Support (#152) ────────────────────────────────────────────────────────────
export type SupportCaseStatus = "open" | "in_progress" | "resolved" | "closed";

export interface SupportCaseMessage {
  id: string;
  author: "user" | "agent";
  body: string;
  createdAt: Date;
}

export interface SupportCase {
  id: string;
  caseReference: string;
  userId: string;
  /** Gift the case relates to; omitted for general enquiries opened from the support widget. */
  giftId?: string;
  reason: string;
  details?: string;
  status: SupportCaseStatus;
  /** Conversation thread between the user and support agents. */
  messages: SupportCaseMessage[];
  /** True when an agent has replied since the user last viewed the case. */
  hasUnreadReply: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Stellar ──────────────────────────────────────────────────────────────────
export interface StellarAccount {
  publicKey: string;
  sequence: string;
  balances: StellarBalance[];
}

export interface StellarBalance {
  assetCode: string;
  assetIssuer?: string;
  balance: string;
}

export interface EscrowContractState {
  contractId: string;
  sender: string;
  recipient: string;
  amountUsdc: string;
  unlockTimestamp: number;
  claimed: boolean;
}
