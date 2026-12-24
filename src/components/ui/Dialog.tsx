"use client";

/**
 * Accessible Dialog component.
 *
 * - Traps focus inside the dialog while open.
 * - Returns focus to the trigger element on close.
 * - Closes on Escape key press.
 * - Sets aria-modal, role="dialog", and aria-labelledby for screen readers.
 */

import { useEffect, useRef, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./Dialog.module.css";

const FOCUSABLE_SELECTORS = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Element that triggered the dialog — focus returns here on close */
  triggerRef?: React.RefObject<HTMLElement | null>;
  title: string;
  children: ReactNode;
  /** id for aria-labelledby — auto-generated from title if omitted */
  labelId?: string;
  /** Disables all interactive content inside the dialog (e.g. while submitting) */
  disabled?: boolean;
  /** Shows a loading indicator and marks the dialog as busy */
  loading?: boolean;
  /** Error message announced to assistive technology */
  error?: string;
}

export function Dialog({
  open,
  onClose,
  triggerRef,
  title,
  children,
  labelId,
  disabled = false,
  loading = false,
  error,
}: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = labelId ?? `dialog-title-${title.toLowerCase().replace(/\s+/g, "-")}`;

  // Capture the element that had focus before the dialog opened so it can be
  // restored on close even if the dialog unmounts before the effect cleanup.
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Lock scroll and trap focus when open
  useEffect(() => {
    if (!open) return;

    previouslyFocusedRef.current = (document.activeElement as HTMLElement) ?? null;

    // Move focus into the dialog on next tick so the element is painted
    const frameId = requestAnimationFrame(() => {
      if (!dialogRef.current) return;
      const firstFocusable = dialogRef.current.querySelector<HTMLElement>(FOCUSABLE_SELECTORS);
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        // Fall back to focusing the dialog container itself so focus is not lost
        dialogRef.current.focus();
      }
    });

    // Prevent background scroll
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      cancelAnimationFrame(frameId);
      document.body.style.overflow = previousOverflow;
      // Return focus to trigger or wherever focus was before
      const returnTarget =
        (triggerRef?.current as HTMLElement | null) ?? previouslyFocusedRef.current;
      if (returnTarget && document.contains(returnTarget)) {
        returnTarget.focus();
      }
      previouslyFocusedRef.current = null;
    };
  }, [open, triggerRef]);

  // Focus trap: keep Tab/Shift+Tab cycling inside the dialog
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }

      if (e.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS)
      ).filter((el) => !el.closest("[aria-hidden='true']"));

      if (focusable.length === 0) {
        // Nothing focusable inside: keep focus on the dialog container
        e.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        // Shift+Tab: if we're on the first element (or outside the dialog), wrap to last
        if (active === first || !dialogRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        // Tab: if we're on the last element (or outside the dialog), wrap to first
        if (active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    [onClose]
  );

  // Backdrop click closes the dialog
  const handleBackdropClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget) {
        onClose();
      }
    },
    [onClose]
  );

  // If focus somehow escapes the dialog while open, pull it back in
  const handleBlur = useCallback((e: React.FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as HTMLElement | null;
    if (next && dialogRef.current && !dialogRef.current.contains(next)) {
      const firstFocusable = dialogRef.current.querySelector<HTMLElement>(FOCUSABLE_SELECTORS);
      (firstFocusable ?? dialogRef.current).focus();
    }
  }, []);

  if (!open) return null;

  // Render into a portal so z-index / stacking context is predictable
  return createPortal(
    <div
      className={styles.backdrop}
      onClick={handleBackdropClick}
      // Backdrop should not be reachable by keyboard
      aria-hidden="false"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={loading || undefined}
        aria-disabled={disabled || undefined}
        className={styles.dialog}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        // dialogs need a tabIndex so they can receive focus themselves
        tabIndex={-1}
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {loading && (
          <p role="status" className={styles.status}>
            Loading…
          </p>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div
          className={styles.content}
          // Prevent interaction with content while disabled or loading
          aria-hidden={disabled || loading ? "true" : undefined}
          style={disabled || loading ? { pointerEvents: "none", opacity: 0.6 } : undefined}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}
