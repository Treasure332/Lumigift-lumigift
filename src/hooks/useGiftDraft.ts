/**
 * useGiftDraft — persists non-sensitive draft fields to localStorage
 * so the gift wizard can recover its state after an accidental page refresh
 * and so draft state stays in sync across open browser tabs.
 *
 * Security rules (issue #33):
 *   - Payment secrets and OTPs are NEVER stored.
 *   - Raw recipient phone numbers are NEVER stored (only name, email, message,
 *     amount, unlock date, and the current wizard step).
 *   - localStorage is shared across tabs of the same origin, so a `storage`
 *     event listener keeps every open tab's draft in sync.
 *
 * The hook returns `{ draft, readDraft, saveDraft, clearDraft }`. `draft` is
 * reactive: it updates whenever localStorage changes (e.g. from another tab).
 *
 * Writes are debounced (500 ms) so rapid typing does not hammer localStorage.
 * `clearDraft` removes the persisted draft immediately (used on successful
 * submission or explicit discard).
 */

import { useCallback, useEffect, useRef, useState } from "react";

const STORAGE_KEY = "lumigift_gift_draft_v1";
const WRITE_DEBOUNCE_MS = 500;

/**
 * Fields that must never be persisted in plain text. They are stripped before
 * the draft is written to localStorage (and on read, in case an older version
 * of the app stored them).
 */
const SENSITIVE_FIELDS = ["recipientPhone", "phone", "otp", "paymentSecret"] as const;

/**
 * Only safe, non-sensitive fields are persisted.
 * Phone, OTP, and payment details are deliberately excluded.
 */
export interface GiftDraft {
  /** Current wizard step (0-indexed) */
  step: number;
  recipientName?: string;
  /** Optional email — kept only if the user explicitly typed it */
  recipientEmail?: string;
  amountNgn?: number;
  message?: string;
  unlockAt?: string;
  templateId?: string;
  isPublic?: boolean;
  /** Selected payment provider — not sensitive, just the user's choice */
  paymentProvider?: "paystack" | "stripe";
}

/** Returns a copy of the draft with sensitive fields removed. */
function sanitizeDraft(draft: GiftDraft): GiftDraft {
  const copy: Record<string, unknown> = { ...draft };
  for (const field of SENSITIVE_FIELDS) {
    delete copy[field];
  }
  return copy as GiftDraft;
}

function safeParse(raw: string | null): GiftDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    // Basic shape guard — must have a numeric step
    if (typeof parsed?.step !== "number") return null;
    return sanitizeDraft(parsed as GiftDraft);
  } catch {
    return null;
  }
}

/** Deep-equality check for drafts so we do not re-render on no-op storage events. */
function draftEqual(a: GiftDraft | null, b: GiftDraft | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function useGiftDraft() {
  // Hydrate synchronously on first render so a refresh restores the draft
  // without an extra render/flash of empty state.
  const [draft, setDraft] = useState<GiftDraft | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return safeParse(localStorage.getItem(STORAGE_KEY));
    } catch {
      return null;
    }
  });

  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cancel any pending debounced write on unmount.
  useEffect(() => {
    return () => {
      if (debounceTimer.current !== null) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
    };
  }, []);

  // Sync draft state across tabs: when another tab writes to localStorage the
  // `storage` event fires here, and we adopt the new value.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      const next = safeParse(e.newValue);
      // Only re-render when the value actually changed — prevents loops.
      if (!draftEqual(draft, next)) {
        setDraft(next);
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [draft]);

  const readDraft = useCallback((): GiftDraft | null => draft, [draft]);

  const saveDraft = useCallback((nextDraft: GiftDraft) => {
    const sanitized = sanitizeDraft(nextDraft);
    setDraft(sanitized);
    if (typeof window === "undefined") return;

    // Debounce the localStorage write so rapid field changes coalesce.
    if (debounceTimer.current !== null) {
      clearTimeout(debounceTimer.current);
    }
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
      } catch {
        // Quota exceeded or private-browsing restriction — fail silently
      }
    }, WRITE_DEBOUNCE_MS);
  }, []);

  const clearDraft = useCallback(() => {
    // Cancel any pending write so it cannot resurrect the cleared draft.
    if (debounceTimer.current !== null) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    if (typeof window !== "undefined") {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Storage unavailable — nothing to clear
      }
    }
    setDraft(null);
  }, []);

  return { draft, readDraft, saveDraft, clearDraft };
}
