import pool from "@/lib/db";
import { NotificationChannel, sendNotification } from "@/server/services/notification.service";

type ReminderMilestone = 24 | 48;

interface GiftReminderRow {
  id: string;
  phone: string;
  email: string | null;
  amount_usdc: string;
  sms_enabled: boolean;
  email_enabled: boolean;
}

const BATCH_SIZE = 100;

function reminderColumn(milestone: ReminderMilestone): string {
  return milestone === 24 ? "reminder_24h_sent_at" : "reminder_48h_sent_at";
}

async function findDueReminders(
  client: Awaited<ReturnType<typeof pool.connect>>,
  milestone: ReminderMilestone,
  now: Date
): Promise<GiftReminderRow[]> {
  const column = reminderColumn(milestone);
  const ageWindow =
    milestone === 24
      ? "g.unlock_at <= $1 - INTERVAL '24 hours' AND g.unlock_at > $1 - INTERVAL '48 hours'"
      : "g.unlock_at <= $1 - INTERVAL '48 hours'";

  const { rows } = await client.query<GiftReminderRow>(
    `SELECT
       g.id,
       u.phone,
       COALESCE(u.email, g.recipient_email) AS email,
       g.amount_usdc,
       COALESCE(sms_pref.enabled, TRUE) AS sms_enabled,
       COALESCE(email_pref.enabled, TRUE) AS email_enabled
     FROM gifts g
     JOIN users u
       ON u.phone_hash = g.recipient_phone_hash
      AND u.deleted_at IS NULL
     LEFT JOIN user_notification_preferences sms_pref
       ON sms_pref.user_id = u.id
      AND sms_pref.channel = 'sms'
      AND sms_pref.category = 'lifecycle'
     LEFT JOIN user_notification_preferences email_pref
       ON email_pref.user_id = u.id
      AND email_pref.channel = 'email'
      AND email_pref.category = 'lifecycle'
     WHERE g.status IN ('funded', 'locked', 'unlocked')
       AND g.claim_tx_hash IS NULL
       AND g.deleted_at IS NULL
       AND g.${column} IS NULL
       AND ${ageWindow}
     ORDER BY g.unlock_at ASC
     LIMIT $2
     FOR UPDATE OF g SKIP LOCKED`,
    [now, BATCH_SIZE]
  );
  return rows;
}

/**
 * Sends one 24-hour or 48-hour post-unlock reminder for each eligible gift.
 * The reminder timestamp is committed only after all enabled channels succeed.
 */
export async function processGiftClaimReminders(now: Date = new Date()): Promise<number> {
  const client = await pool.connect();
  let remindersSent = 0;

  try {
    await client.query("BEGIN");

    for (const milestone of [24, 48] as const) {
      const column = reminderColumn(milestone);
      const gifts = await findDueReminders(client, milestone, now);

      for (const gift of gifts) {
        let deliverySucceeded = true;
        const hasDeliveryChannel = gift.sms_enabled || (gift.email_enabled && !!gift.email);
        const dedupKey = `gift-claim-reminder:${gift.id}:${milestone}h`;

        if (gift.sms_enabled) {
          const result = await sendNotification(
            NotificationChannel.Sms,
            {
              type: "gift_claim_reminder",
              phone: gift.phone,
              giftId: gift.id,
              amountUsdc: gift.amount_usdc,
              reminderNumber: milestone === 24 ? 1 : 2,
            },
            { dedupKey: `${dedupKey}:sms` }
          );
          deliverySucceeded &&= result.status === "sent";
        }

        if (gift.email && gift.email_enabled) {
          const result = await sendNotification(
            NotificationChannel.Email,
            {
              type: "gift_claim_reminder",
              to: gift.email,
              giftId: gift.id,
              amountUsdc: gift.amount_usdc,
              reminderNumber: milestone === 24 ? 1 : 2,
            },
            { dedupKey: `${dedupKey}:email` }
          );
          deliverySucceeded &&= result.status === "sent";
        }

        if (!deliverySucceeded) {
          console.error("[gift-reminders] delivery failed", {
            giftId: gift.id,
            milestone,
          });
          continue;
        }

        await client.query(
          `UPDATE gifts
           SET ${column} = $2, updated_at = NOW()
           WHERE id = $1
             AND status IN ('funded', 'locked', 'unlocked')
             AND claim_tx_hash IS NULL
             AND deleted_at IS NULL
             AND ${column} IS NULL`,
          [gift.id, now]
        );
        if (hasDeliveryChannel) remindersSent++;
      }
    }

    await client.query("COMMIT");
    return remindersSent;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
