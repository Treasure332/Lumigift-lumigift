import { Resend } from "resend";

let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) {
    _resend = new Resend(process.env.RESEND_API_KEY ?? "");
  }
  return _resend;
}

const FROM = process.env.RESEND_FROM_EMAIL ?? "Lumigift <gifts@lumigift.com>";

export interface GiftEmailData {
  recipientName: string;
  senderName?: string;
  amountNgn?: number;
  unlockAt?: Date;
  message?: string;
  /** JWT claim token — when present the email includes a deep-link CTA (issue #701). */
  claimToken?: string;
}

function baseTemplate(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 0; background: #0d0d14; font-family: Inter, system-ui, sans-serif; color: #f0f0f5; }
    .container { max-width: 560px; margin: 40px auto; background: #16161f; border: 1px solid #2a2a3a; border-radius: 16px; overflow: hidden; }
    .header { background: linear-gradient(135deg, #6c3bff, #5a2ee0); padding: 32px 40px; text-align: center; }
    .header h1 { margin: 0; font-size: 24px; color: #fff; }
    .body { padding: 32px 40px; }
    .body p { margin: 0 0 16px; font-size: 15px; line-height: 1.6; color: #c0c0d0; }
    .highlight { background: #1e1e2a; border-radius: 12px; padding: 20px 24px; margin: 24px 0; }
    .highlight .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #9898b0; margin: 0 0 4px; }
    .highlight .value { font-size: 18px; font-weight: 700; color: #f0f0f5; margin: 0; }
    .footer { padding: 20px 40px; text-align: center; font-size: 12px; color: #5a5a72; border-top: 1px solid #1e1e2a; }
    .btn { display: inline-block; background: #6c3bff; color: #fff; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-weight: 600; font-size: 14px; margin: 8px 0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1>🎁 Lumigift</h1></div>
    <div class="body">${body}</div>
    <div class="footer">© 2024 Lumigift · <a href="{{unsubscribe_url}}" style="color:#5a5a72">Unsubscribe</a></div>
  </div>
</body>
</html>`;
}

/** Notifies a recipient that a time-locked gift was sent to them. Shows the unlock date; amount and message stay hidden until unlock. */
export async function sendGiftReceivedEmail(to: string, data: GiftEmailData): Promise<void> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://lumigift.com";
  const claimUrl = data.claimToken
    ? `${appUrl}/claim?token=${encodeURIComponent(data.claimToken)}`
    : null;

  const body = `
    <p>Hi ${data.recipientName},</p>
    <p>You've received a time-locked gift${data.senderName ? ` from <strong>${data.senderName}</strong>` : ""}! 🎉</p>
    <div class="highlight">
      <p class="label">Unlocks on</p>
      <p class="value">${data.unlockAt ? data.unlockAt.toLocaleDateString("en-NG", { dateStyle: "long" }) : "a surprise date"}</p>
    </div>
    <p>The gift amount and any personal message will be revealed when it unlocks. Stay tuned!</p>
    ${
      claimUrl
        ? `<p style="text-align:center;margin-top:24px"><a class="btn" href="${claimUrl}">View Your Gift</a></p>
           <p style="font-size:12px;color:#9898b0;text-align:center;margin-top:8px">Or copy this link: ${claimUrl}</p>`
        : ""
    }
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: "🎁 You've received a Lumigift!",
    html: baseTemplate("You've received a Lumigift!", body),
  });
}

/** Sent when a gift's unlock time has passed, prompting the recipient to claim it. */
export async function sendUnlockReminderEmail(to: string, data: GiftEmailData): Promise<void> {
  const body = `
    <p>Hi ${data.recipientName},</p>
    <p>Great news — your Lumigift has just unlocked! 🔓</p>
    ${data.amountNgn ? `<div class="highlight"><p class="label">Gift Amount</p><p class="value">₦${data.amountNgn.toLocaleString("en-NG")}</p></div>` : ""}
    ${data.message ? `<div class="highlight"><p class="label">Message</p><p class="value" style="font-size:15px;font-style:italic">"${data.message}"</p></div>` : ""}
    <p>Log in to claim your gift now.</p>
    <a class="btn" href="${process.env.NEXT_PUBLIC_APP_URL ?? "https://lumigift.com"}/dashboard">Claim Your Gift</a>
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: "🔓 Your Lumigift has unlocked!",
    html: baseTemplate("Your Lumigift has unlocked!", body),
  });
}

export async function sendGiftClaimReminderEmail(
  to: string,
  giftId: string,
  amountUsdc: string,
  reminderNumber: 1 | 2
): Promise<void> {
  const claimLink = `${process.env.NEXT_PUBLIC_APP_URL ?? "https://lumigift.com"}/gifts/${encodeURIComponent(giftId)}`;
  const title =
    reminderNumber === 1
      ? "Your Lumigift is waiting to be claimed"
      : "Second reminder: claim your Lumigift";
  const body = `
    <p>Your ${amountUsdc} USDC Lumigift has unlocked and is still waiting to be claimed.</p>
    ${reminderNumber === 2 ? "<p>This is your second reminder to claim your gift.</p>" : ""}
    <a class="btn" href="${claimLink}">Claim Your Gift</a>
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: title,
    html: baseTemplate(title, body),
  });
}

/**
 * Sent when a user requests account deletion (Issue #516). Gives them a
 * reactivation link that cancels the scheduled deletion within the 30-day
 * grace period.
 */
export async function sendAccountDeletionEmail(to: string, cancelUrl: string): Promise<void> {
  const body = `
    <p>We're sorry to see you go.</p>
    <p>Your Lumigift account is scheduled for permanent deletion in 30 days.
    Until then your data is untouched — change your mind any time by clicking
    the link below.</p>
    <p><a class="btn" href="${cancelUrl}">Cancel account deletion</a></p>
    <p>If you didn't request this, click the link above immediately to keep
    your account.</p>
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: "Your Lumigift account is scheduled for deletion",
    html: baseTemplate("Account deletion scheduled", body),
  });
}

/**
 * Sent when a GDPR/NDPR data export job is ready to download (Issue #515).
 * The link expires in 1 hour, matching NDPR's "secure, time-bound" guidance.
 */
export async function sendDataExportReadyEmail(to: string, downloadUrl: string): Promise<void> {
  const body = `
    <p>Your Lumigift data export is ready.</p>
    <p>For security, this link expires in 1 hour and can only be used once.</p>
    <p><a class="btn" href="${downloadUrl}">Download your data</a></p>
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: "Your Lumigift data export is ready",
    html: baseTemplate("Your data export is ready", body),
  });
}

/** Sent to the recipient once a gift has been claimed and funds sent to their wallet. */
export async function sendClaimConfirmationEmail(to: string, data: GiftEmailData): Promise<void> {
  const body = `
    <p>Hi ${data.recipientName},</p>
    <p>Your Lumigift has been successfully claimed! ✅</p>
    ${data.amountNgn ? `<div class="highlight"><p class="label">Amount Claimed</p><p class="value">₦${data.amountNgn.toLocaleString("en-NG")}</p></div>` : ""}
    <p>The funds have been sent to your Stellar wallet. Thank you for using Lumigift!</p>
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: "✅ Lumigift claimed successfully",
    html: baseTemplate("Lumigift claimed!", body),
  });
}

export type ModerationNoticeAction = "approved" | "warned" | "cancelled" | "banned";

function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

export async function sendModerationNoticeEmail(
  to: string,
  senderName: string,
  action: ModerationNoticeAction
): Promise<void> {
  const notices: Record<ModerationNoticeAction, { subject: string; message: string }> = {
    approved: {
      subject: "A Lumigift report was reviewed",
      message:
        "A report involving one of your gifts was reviewed and dismissed. No action was taken on the gift.",
    },
    warned: {
      subject: "Important notice about your Lumigift account",
      message:
        "We received a report about a gift you sent. Please make sure your gifts and messages follow our community guidelines.",
    },
    cancelled: {
      subject: "A Lumigift gift was cancelled",
      message:
        "A gift you sent was cancelled following a moderation review. If a payment was captured, its refund will be processed according to our cancellation policy.",
    },
    banned: {
      subject: "Your Lumigift account has been suspended",
      message:
        "Your Lumigift account has been suspended following a moderation review. Contact support if you believe this was a mistake.",
    },
  };
  const notice = notices[action];
  const safeName = escapeEmailHtml(senderName || "there");
  const body = `<p>Hi ${safeName},</p><p>${notice.message}</p><p>If you have questions, please contact Lumigift support.</p>`;
  const { error } = await getResend().emails.send({
    from: FROM,
    to,
    subject: notice.subject,
    html: baseTemplate(notice.subject, body),
  });
  if (error) {
    throw new Error(`Moderation notification email failed: ${error.message}`);
  }
}

export interface ReferralCreditEmailData {
  referrerName: string;
  rewardAmountNgn: number;
  referredName?: string;
}

/** Sent to a referrer when a referred user funds their first gift and the reward is credited. */
export async function sendReferralCreditEmail(
  to: string,
  data: ReferralCreditEmailData
): Promise<void> {
  const body = `
    <p>Hi ${data.referrerName},</p>
    <p>Great news — your referral reward has been credited! 🎉</p>
    <p>${data.referredName ? `<strong>${data.referredName}</strong>` : "Someone you referred"} just funded their first Lumigift, so your reward is now in your account.</p>
    <div class="highlight">
      <p class="label">Reward Credited</p>
      <p class="value">₦${data.rewardAmountNgn.toLocaleString("en-NG")}</p>
    </div>
    <p>Thank you for spreading the joy of gifting. Keep referring friends to earn more rewards!</p>
    <a class="btn" href="${process.env.NEXT_PUBLIC_APP_URL ?? "https://lumigift.com"}/dashboard">View Your Rewards</a>
  `;
  await getResend().emails.send({
    from: FROM,
    to,
    subject: "🎉 Your Lumigift referral reward has been credited!",
    html: baseTemplate("Referral reward credited!", body),
  });
}
