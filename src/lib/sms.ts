import axios, { AxiosError } from "axios";
import { serverConfig } from "@/server/config";
import { generateOtp, storeOtp } from "@/lib/otp";

const termiiClient = axios.create({
  baseURL: "https://api.ng.termii.com/api",
  headers: { "Content-Type": "application/json" },
});

type TermiiResponse = {
  status?: string;
  message?: string;
  data?: unknown;
};

/**
 * Supported locales for SMS notification templates.
 * `en` is the baseline; `ha` (Hausa, issue #628) and `yo` (Yoruba, issue #715)
 * are the two largest user bases in Nigeria.
 */
export type SmsLocale = "en" | "ha" | "yo";

const DEFAULT_LOCALE: SmsLocale = "en";

/**
 * Locale-aware SMS template map. Each template is a function receiving the
 * interpolation values for that message and returning the final SMS body.
 */
const smsTemplates = {
  newDeviceAlert: {
    en: ({ time, country, reportUrl }: { time: string; country: string; reportUrl: string }) =>
      `Lumigift: New login detected on your account.\n` +
      `Time: ${time}\nLocation: ${country}\n` +
      `Not you? Report it: ${reportUrl}`,
    ha: ({ time, country, reportUrl }: { time: string; country: string; reportUrl: string }) =>
      `Lumigift: An gano sabon shiga a asusunka.\n` +
      `Lokaci: ${time}\nWuri: ${country}\n` +
      `Ba kai ba? Kai rahoto: ${reportUrl}`,
    yo: ({ time, country, reportUrl }: { time: string; country: string; reportUrl: string }) =>
      `Lumigift: A ti ri wiwọle tuntun si akọọlẹ rẹ.\n` +
      `Akoko: ${time}\nIbi: ${country}\n` +
      `Kii ṣe iwọ? Jabo rẹ: ${reportUrl}`,
  },
  otp: {
    en: ({ otp }: { otp: string }) =>
      `Your Lumigift verification code is: ${otp}. Valid for 10 minutes.`,
    ha: ({ otp }: { otp: string }) =>
      `Lambar tabbatarwa ta Lumigift ɗinka ita ce: ${otp}. Tana aiki na minti 10.`,
    yo: ({ otp }: { otp: string }) =>
      `Koodu ìmúdájú Lumigift rẹ ni: ${otp}. Ó wúlò fún ìṣẹ́jú 10.`,
  },
  giftInvitation: {
    en: ({ senderName, claimLink }: { senderName: string; claimLink: string }) =>
      `${senderName} sent you a gift on Lumigift! 🎁\n` +
      `Register to claim it: ${claimLink}\n` +
      `Valid for 30 days.`,
    ha: ({ senderName, claimLink }: { senderName: string; claimLink: string }) =>
      `${senderName} ya aika maka da kyauta a Lumigift! 🎁\n` +
      `Yi rijista don karɓarta: ${claimLink}\n` +
      `Tana aiki na kwanaki 30.`,
    yo: ({ senderName, claimLink }: { senderName: string; claimLink: string }) =>
      `${senderName} fi ránṣẹ́ ẹ̀bùn kan sí ọ lórí Lumigift! 🎁\n` +
      `Forúkọsílẹ̀ láti gbà á: ${claimLink}\n` +
      `Ó wúlò fún ọjọ́ 30.`,
  },
  giftClaimedAlert: {
    en: ({ recipientName, amountUsdc }: { recipientName: string; amountUsdc: string }) =>
      `Lumigift: 🎉 ${recipientName} just claimed your ${amountUsdc} USDC gift!`,
    ha: ({ recipientName, amountUsdc }: { recipientName: string; amountUsdc: string }) =>
      `Lumigift: 🎉 ${recipientName} ya karɓi kyautar ${amountUsdc} USDC ɗinka yanzu!`,
    yo: ({ recipientName, amountUsdc }: { recipientName: string; amountUsdc: string }) =>
      `Lumigift: 🎉 ${recipientName} ṣẹ̀ṣẹ̀ gba ẹ̀bùn ${amountUsdc} USDC rẹ!`,
  },
  giftFundedAlert: {
    en: ({ amountUsdc }: { amountUsdc: string }) =>
      `Lumigift: 🎁 A ${amountUsdc} USDC gift has been funded for you! Open the app to claim it.`,
    ha: ({ amountUsdc }: { amountUsdc: string }) =>
      `Lumigift: 🎁 An saka kyautar ${amountUsdc} USDC maka! Buɗe manhajar don karɓarta.`,
    yo: ({ amountUsdc }: { amountUsdc: string }) =>
      `Lumigift: 🎁 A ti fi ẹ̀bùn ${amountUsdc} USDC pamọ́ fún ọ! Ṣí ìmúdájú app láti gbà á.`,
  },
  accountDeletionAlert: {
    en: ({ cancelUrl }: { cancelUrl: string }) =>
      `Lumigift: Your account is scheduled for deletion in 30 days. ` +
      `Didn't mean to? Cancel here: ${cancelUrl}`,
    ha: ({ cancelUrl }: { cancelUrl: string }) =>
      `Lumigift: An shirya share asusunka cikin kwanaki 30. ` +
      `Ba haka kake nufi ba? Soke nan: ${cancelUrl}`,
    yo: ({ cancelUrl }: { cancelUrl: string }) =>
      `Lumigift: A ti ṣètò láti pa akọọlẹ rẹ rẹ́ ní ọjọ́ 30. ` +
      `Kò jẹ́ ohun tí o fẹ́? Fagilé níbí: ${cancelUrl}`,
  },
  expiryGraceReminder: {
    en: ({ amountUsdc, refundDueAt, claimUrl }: { amountUsdc: string; refundDueAt: string; claimUrl: string }) =>
      `Lumigift: Your ${amountUsdc} USDC gift has expired. 🎁\n` +
      `Claim it before ${refundDueAt} or it will be refunded to the sender: ` +
      `${claimUrl}`,
    ha: ({ amountUsdc, refundDueAt, claimUrl }: { amountUsdc: string; refundDueAt: string; claimUrl: string }) =>
      `Lumigift: Kyautar ${amountUsdc} USDC ɗinka ta ƙare. 🎁\n` +
      `Karɓa kafin ${refundDueAt} in ba haka ba za a mayar wa mai aikawa: ` +
      `${claimUrl}`,
    yo: ({ amountUsdc, refundDueAt, claimUrl }: { amountUsdc: string; refundDueAt: string; claimUrl: string }) =>
      `Lumigift: Ẹ̀bùn ${amountUsdc} USDC rẹ ti kọjá. 🎁\n` +
      `Gbà á kí ó tó ${refundDueAt} tàbí a ó dá a padà fún olùránṣẹ́: ` +
      `${claimUrl}`,
  },
  occasionReminder: {
    en: ({ contactName, label, when, link }: { contactName: string; label: string; when: string; link: string }) =>
      `Lumigift: ${contactName}'s ${label} is ${when}! 🎁\n` +
      `Send a time-locked gift now: ${link}`,
    ha: ({ contactName, label, when, link }: { contactName: string; label: string; when: string; link: string }) =>
      `Lumigift: ${label} na ${contactName} yana ${when}! 🎁\n` +
      `Aika kyautar da aka kulle lokaci yanzu: ${link}`,
    yo: ({ contactName, label, when, link }: { contactName: string; label: string; when: string; link: string }) =>
      `Lumigift: ${label} ti ${contactName} wà ní ${when}! 🎁\n` +
      `Fi ẹ̀bùn tí a fi àkókò dè ránṣẹ́ báyìí: ${link}`,
  },
} as const;

/**
 * Resolves a locale to a supported SMS locale, falling back to `en`.
 */
function resolveLocale(locale?: string | null): SmsLocale {
  if (locale === "ha" || locale === "yo" || locale === "en") {
    return locale;
  }
  return DEFAULT_LOCALE;
}

/**
 * Circuit breaker state for Termii SMS deliveries.
 *
 * Opens after `maxFailures` consecutive failures within `windowMs`, then
 * rejects new sends for `cooldownMs`. Resets automatically on success.
 */
class TermiiCircuitBreaker {
  private failureCount = 0;
  private lastFailureTime: number | null = null;
  private openUntil = 0;

  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;

  constructor({
    maxFailures = 5,
    windowMs = 60_000,
    cooldownMs = 60_000,
  }: { maxFailures?: number; windowMs?: number; cooldownMs?: number } = {}) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.cooldownMs = cooldownMs;
  }

  /** Returns true if the circuit is closed (sends allowed). */
  isClosed(): boolean {
    if (Date.now() >= this.openUntil) {
      this.openUntil = 0;
    }
    return this.openUntil === 0;
  }

  /** Records a successful send, resetting the breaker. */
  recordSuccess(): void {
    this.failureCount = 0;
    this.lastFailureTime = null;
  }

  /**
   * Records a failure and returns true when the breaker should open.
   * The breaker opens after `maxFailures` consecutive failures within
   * `windowMs`.
   */
  recordFailure(): boolean {
    const now = Date.now();
    if (this.lastFailureTime && now - this.lastFailureTime <= this.windowMs) {
      this.failureCount += 1;
    } else {
      this.failureCount = 1;
    }
    this.lastFailureTime = now;

    if (this.failureCount >= this.maxFailures) {
      this.openUntil = now + this.cooldownMs;
      return true;
    }
    return false;
  }
}

const circuitBreaker = new TermiiCircuitBreaker();

/**
 * Sleeps for `ms` milliseconds. Used for exponential backoff between retries.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extracts the Termii response status and body from an axios error for
 * logging purposes.
 */
function extractTermiiError(error: unknown): {
  status?: number;
  body?: unknown;
} {
  const axiosError = error as AxiosError<TermiiResponse>;
  return {
    status: axiosError?.response?.status,
    body: axiosError?.response?.data ?? axiosError?.message ?? String(error),
  };
}

/**
 * Sends an SMS payload to Termii with retry logic and circuit breaking.
 *
 * Retries up to 3 times with exponential backoff (1s, 2s, 4s) on transient
 * failures (timeouts and 5xx responses). After 3 failures, throws a helpful
 * error. Circuit breaker opens after 5 consecutive failures within 1 minute,
 * rejecting new sends while open.
 */
async function sendWithRetry(payload: unknown): Promise<void> {
  if (!circuitBreaker.isClosed()) {
    const error = new Error(
      "SMS delivery is temporarily unavailable. Please try again in a minute."
    );
    console.error("[termii] circuit breaker open, refusing send", extractTermiiError(error));
    throw error;
  }

  const delaysMs = [1_000, 2_000, 4_000];
  let lastError: { status?: number; body?: unknown };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await termiiClient.post("/sms/send", payload);
      circuitBreaker.recordSuccess();
      return;
    } catch (error) {
      lastError = extractTermiiError(error);
      console.error(`[termii] send attempt ${attempt + 1}/3 failed`, lastError);

      const isTransient =
        lastError.status === undefined ||
        lastError.status >= 500 ||
        lastError.status === 408 ||
        lastError.status === 429;

      if (!isTransient || attempt === 2) {
        break;
      }

      await sleep(delaysMs[attempt]);
    }
  }

  const opened = circuitBreaker.recordFailure();

  throw new Error(
    `Failed to send SMS after 3 attempts. ${lastError?.body ? String(lastError.body) : "no response"}`
  );
}

/**
 * Sends a new-device login alert to the user via SMS.
 * Called when a login is detected from an unrecognised device fingerprint.
 *
 * @param phone - E.164-formatted destination phone number.
 * @param options.time - Human-readable timestamp of the login event (UTC string).
 * @param options.country - Country name resolved from the login IP address.
 * @param options.reportUrl - URL the user can visit to report a suspicious login.
 * @param options.locale - Optional locale for the SMS template (defaults to `en`).
 * @returns Resolves when the SMS has been dispatched to Termii.
 * @throws If the Termii API returns a non-2xx response after retries.
 */
export async function sendNewDeviceAlert(
  phone: string,
  {
    time,
    country,
    reportUrl,
    locale,
  }: { time: string; country: string; reportUrl: string; locale?: SmsLocale }
): Promise<void> {
  const lang = resolveLocale(locale);
  await sendWithRetry({
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.newDeviceAlert[lang]({ time, country, reportUrl }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/**
 * Generates a 6-digit OTP, sends it to the given phone number via SMS,
 * and returns the generated OTP so the caller can persist it.
 *
 * @param phone - E.164-formatted destination phone number.
 * @param locale - Optional locale for the SMS template (defaults to `en`).
 * @returns The 6-digit OTP string that was sent.
 * @throws If the Termii API returns a non-2xx response after retries.
 */
export async function sendOtp(
  phone: string,
  locale?: SmsLocale
): Promise<string> {
  const otp = generateOtp();
  await storeOtp(phone, otp);

  const lang = resolveLocale(locale);
  await sendWithRetry({
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.otp[lang]({ otp }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
  return otp;
}

/**
 * Sends a gift invitation SMS to an unregistered recipient.
 * The invitation link carries a signed JWT; opening it starts the phone-OTP
 * claim flow, so no account needs to exist beforehand (issue #723).
 *
 * @param phone - E.164-formatted destination phone number.
 * @param invitationToken - The signed invitation JWT for the gift.
 * @param senderName - The name of the person sending the gift.
 * @returns Resolves when the SMS has been dispatched to Termii.
 * @throws If the Termii API returns a non-2xx response after retries.
 */
export async function sendGiftInvitation(
  phone: string,
  invitationToken: string,
  senderName: string,
  locale?: SmsLocale
): Promise<void> {
  const claimLink = `${serverConfig.app.url}/claim/${encodeURIComponent(invitationToken)}`;

  await sendWithRetry({
    to: phone,
    from: serverConfig.termii.senderId,
    sms:
      `${senderName} sent you a gift on Lumigift! 🎁\n` +
      `Claim it with your phone number: ${claimLink}\n` +
      `Link is valid for 7 days and works once.`,
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/**
 * Reminds a recipient that their gift has expired but can still be claimed
 * during the grace period before the escrow is refunded to the sender.
 *
 * @param phone - E.164-formatted destination phone number.
 * @param amountUsdc - The gift amount in USDC.
 * @param refundDueAt - When the grace period ends and the refund is processed.
 * @param locale - Optional locale for the SMS template (defaults to `en`).
 * @returns Resolves when the SMS has been dispatched to Termii.
 * @throws If the Termii API returns a non-2xx response.
 */
/**
 * Notifies the sender that their on-chain escrow has been claimed by the
 * recipient (dispatched from the Stellar event indexer, issue #517).
 *
 * @param phone - E.164-formatted destination phone number (sender's).
 * @param recipientName - Display name of the recipient who claimed the gift.
 * @param amountUsdc - The gift amount in USDC.
 * @param locale - Optional locale for the SMS template (defaults to `en`).
 */
export async function sendGiftClaimedAlert(
  phone: string,
  recipientName: string,
  amountUsdc: string,
  locale?: SmsLocale
): Promise<void> {
  const lang = resolveLocale(locale);
  await termiiClient.post("/sms/send", {
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.giftClaimedAlert[lang]({ recipientName, amountUsdc }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/** Notifies a gift sender when the recipient reacts to their gift. */
export async function sendGiftReactionNotification(
  phone: string,
  recipientName: string,
  emoji: string
): Promise<void> {
  await sendWithRetry({
    to: phone,
    from: serverConfig.termii.senderId,
    sms: `Lumigift: ${recipientName} reacted ${emoji} to your gift.`,
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/**
 * Notifies the recipient that their gift escrow has been funded on-chain
 * (dispatched from the Stellar event indexer, issue #517).
 *
 * @param phone - E.164-formatted destination phone number (recipient's).
 * @param amountUsdc - The gift amount in USDC.
 * @param locale - Optional locale for the SMS template (defaults to `en`).
 */
export async function sendGiftFundedAlert(
  phone: string,
  amountUsdc: string,
  locale?: SmsLocale
): Promise<void> {
  const lang = resolveLocale(locale);
  await termiiClient.post("/sms/send", {
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.giftFundedAlert[lang]({ amountUsdc }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

export async function sendGiftClaimReminder(
  phone: string,
  giftId: string,
  amountUsdc: string,
  reminderNumber: 1 | 2
): Promise<void> {
  const claimLink = `${serverConfig.app.url}/gifts/${encodeURIComponent(giftId)}`;
  const urgency =
    reminderNumber === 1
      ? "Your gift is still waiting for you."
      : "This is your second reminder to claim your gift.";
  await sendWithRetry({
    to: phone,
    from: serverConfig.termii.senderId,
    sms: `Lumigift: ${urgency} Your ${amountUsdc} USDC gift is ready to claim: ${claimLink}`,
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/**
 * Sent when a user requests account deletion (Issue #516). Gives them a
 * reactivation link to cancel the scheduled deletion within the 30-day
 * grace period.
 *
 * @param locale - Optional locale for the SMS template (defaults to `en`).
 */
export async function sendAccountDeletionAlert(
  phone: string,
  cancelUrl: string,
  locale?: SmsLocale
): Promise<void> {
  const lang = resolveLocale(locale);
  await termiiClient.post("/sms/send", {
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.accountDeletionAlert[lang]({ cancelUrl }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/**
 * Sent when a gift expires without being claimed. Tells the recipient the
 * claim deadline before the funds are refunded to the sender.
 */
export async function sendExpiryGraceReminder(
  phone: string,
  amountUsdc: string,
  refundDueAt: Date,
  locale?: SmsLocale
): Promise<void> {
  const lang = resolveLocale(locale);
  await termiiClient.post("/sms/send", {
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.expiryGraceReminder[lang]({
      amountUsdc,
      refundDueAt: refundDueAt.toUTCString(),
      claimUrl: `${serverConfig.app.url}/claim`,
    }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}

/**
 * Sends an occasion reminder SMS to the occasion owner, with a deep link to
 * `/send` pre-filled with the saved contact so they can start a gift in one
 * tap. Issue #519.
 *
 * @param phone - E.164-formatted destination phone number (the occasion owner).
 * @param contactName - The saved contact's name for this occasion.
 * @param label - The occasion label (e.g. "Birthday", "Anniversary").
 * @param occasionId - Used to pre-fill the `/send` link.
 * @param daysUntil - How many days remain until the occasion (7 or 1).
 * @param locale - Optional locale for the SMS template (defaults to `en`).
 */
export async function sendOccasionReminder(
  phone: string,
  contactName: string,
  label: string,
  occasionId: string,
  daysUntil: number,
  locale?: SmsLocale
): Promise<void> {
  const lang = resolveLocale(locale);
  const when =
    daysUntil <= 1
      ? lang === "yo"
        ? "ọ̀la"
        : lang === "ha"
          ? "gobe"
          : "tomorrow"
      : lang === "yo"
        ? `ní ọjọ́ ${daysUntil}`
        : lang === "ha"
          ? `cikin kwanaki ${daysUntil}`
          : `in ${daysUntil} days`;
  const link = `${serverConfig.app.url}/send?occasionId=${encodeURIComponent(occasionId)}`;
  await termiiClient.post("/sms/send", {
    to: phone,
    from: serverConfig.termii.senderId,
    sms: smsTemplates.occasionReminder[lang]({ contactName, label, when, link }),
    type: "plain",
    channel: "generic",
    api_key: serverConfig.termii.apiKey,
  });
}