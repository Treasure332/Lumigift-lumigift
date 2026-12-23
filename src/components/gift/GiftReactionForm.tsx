"use client";

import { useState } from "react";
import { useCsrf } from "@/hooks/useCsrf";
import { ALLOWED_REACTIONS } from "@/types/schemas";
import type { GiftReactionSummary } from "@/types";
import styles from "./GiftReactionForm.module.css";

interface Props {
  giftId: string;
  existing?: GiftReactionSummary;
}

/** Lets a recipient send or update an emoji reaction + optional thank-you note. */
export function GiftReactionForm({ giftId, existing }: Props) {
  const { csrfFetch } = useCsrf();
  const [reaction, setReaction] = useState<GiftReactionSummary | undefined>(existing);
  const [emoji, setEmoji] = useState<string | null>(existing?.emoji ?? null);
  const [message, setMessage] = useState(existing?.message ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guards against rapid double-clicks before React re-renders the disabled button.
  const inFlightRef = useRef(false);

  async function handleReact(selectedEmoji: string) {
    setEmoji(selectedEmoji);
    setSubmitting(true);
    setError(null);
    try {
      const res = await csrfFetch(`/api/v1/gifts/${giftId}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          emoji: selectedEmoji,
          ...(message.trim() ? { message: message.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      setReaction(json.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your reaction");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className={styles.form}>
      {reaction && (
        <p className={styles.sent} role="status">
          You reacted <span aria-hidden="true">{reaction.emoji}</span>
          {reaction.message && <> &mdash; &ldquo;{reaction.message}&rdquo;</>}
        </p>
      )}
      <label className={styles.label}>
        Thank-you note (optional)
        <textarea
          className={styles.textarea}
          maxLength={280}
          rows={3}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <fieldset className={styles.emojis}>
        <legend>{reaction ? "Change your reaction" : "Say thanks to the sender"}</legend>
        {ALLOWED_REACTIONS.map((r) => (
          <button
            key={r}
            type="button"
            className={styles.emoji}
            aria-pressed={emoji === r}
            disabled={submitting}
            onClick={() => handleReact(r)}
          >
            {r}
          </button>
        ))}
      </fieldset>
      <p className={styles.hint}>
        Selecting an emoji sends your reaction. You can change it later.
      </p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {submitting && <p role="status">Sending reaction…</p>}
    </div>
  );
}
