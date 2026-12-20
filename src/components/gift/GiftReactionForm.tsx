"use client";

import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCsrf } from "@/hooks/useCsrf";
import { useToast } from "@/hooks/useToast";
import { Button } from "@/components/ui/Button";
import { ALLOWED_REACTIONS } from "@/types/schemas";
import type { GiftReactionSummary } from "@/types";
import styles from "./GiftReactionForm.module.css";

interface Props {
  giftId: string;
  existing?: GiftReactionSummary;
}

/** Lets a recipient send one immutable emoji reaction + optional thank-you note. */
export function GiftReactionForm({ giftId, existing }: Props) {
  const { csrfFetch } = useCsrf();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const [emoji, setEmoji] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState<GiftReactionSummary | undefined>(existing);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guards against rapid double-clicks before React re-renders the disabled button.
  const inFlightRef = useRef(false);

  const giftQueryKey = ["gift", giftId] as const;

  const reactionMutation = useMutation<
    GiftReactionSummary,
    Error,
    { emoji: string; message?: string },
    { previous: GiftReactionSummary | undefined }
  >({
    mutationFn: async ({ emoji: chosen, message: note }) => {
      const res = await csrfFetch(`/api/v1/gifts/${giftId}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji: chosen, ...(note ? { message: note } : {}) }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error);
      return json.data as GiftReactionSummary;
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: giftQueryKey });
      const previous = queryClient.getQueryData<GiftReactionSummary | undefined>(giftQueryKey);
      const optimistic: GiftReactionSummary = {
        emoji: variables.emoji,
        ...(variables.message ? { message: variables.message } : {}),
      } as GiftReactionSummary;
      // Show the reacted state immediately, before the server responds.
      setSent(optimistic);
      setPending(true);
      setError(null);
      queryClient.setQueryData(giftQueryKey, optimistic);
      return { previous };
    },
    onError: (err, _variables, context) => {
      // Roll back to the snapshot taken in onMutate.
      setSent(context?.previous);
      queryClient.setQueryData(giftQueryKey, context?.previous);
      const msg = err instanceof Error ? err.message : "Could not send your reaction";
      setError(msg);
      addToast(msg, "error");
    },
    onSettled: () => {
      setPending(false);
      inFlightRef.current = false;
      void queryClient.invalidateQueries({ queryKey: giftQueryKey });
    },
  });

  const submitting = pending || reactionMutation.isPending;

  if (sent && !submitting) {
    return (
      <p className={styles.sent} role="status">
        You reacted <span aria-hidden="true">{sent.emoji}</span>
        {sent.message && <> &mdash; &ldquo;{sent.message}&rdquo;</>}
      </p>
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!emoji || inFlightRef.current || reactionMutation.isPending) return;
    inFlightRef.current = true;
    const trimmed = message.trim();
    reactionMutation.mutate({ emoji, ...(trimmed ? { message: trimmed } : {}) });
  }

  return (
    <form className={styles.form} onSubmit={handleSubmit} noValidate>
      <fieldset className={styles.emojis}>
        <legend>Say thanks to the sender</legend>
        {ALLOWED_REACTIONS.map((r) => (
          <button
            key={r}
            type="button"
            className={styles.emoji}
            aria-pressed={emoji === r}
            onClick={() => setEmoji(r)}
          >
            {r}
          </button>
        ))}
      </fieldset>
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
      <p className={styles.hint}>Reactions can&rsquo;t be edited after sending.</p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <Button type="submit" loading={submitting} disabled={!emoji || submitting}>
        Send reaction
      </Button>
    </form>
  );
}
