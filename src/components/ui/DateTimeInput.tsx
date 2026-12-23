"use client";

/**
 * DateTimeInput — shared UTC-aware date/time input component (issue #51).
 *
 * Wraps <input type="datetime-local"> with:
 *  - Full ARIA labelling (label, hint, error, min/max semantics)
 *  - UTC conversion: the value the consumer receives and sets is always a
 *    UTC ISO-8601 string; the input displays the equivalent local time
 *  - DST ambiguity warning when the picked time falls in a spring-forward gap
 *  - Accessible error/hint messaging via aria-describedby
 */

import { forwardRef, useId, useEffect, useState } from "react";
import { localDateTimeToUtcIso, isAmbiguousDstTransition } from "@/lib/dateFormat";
import styles from "./DateTimeInput.module.css";

// Storybook stories live in DateTimeInput.stories.tsx (issue #643).

export interface DateTimeInputProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange"
> {
  /** Visible label text (required for accessibility). */
  label: string;
  /**
   * The current value as a UTC ISO-8601 string (e.g. "2025-06-01T10:00:00.000Z").
   * Pass an empty string when no value has been selected.
   */
  value?: string;
  /**
   * Called with the new UTC ISO-8601 string whenever the user changes the input.
   * Receives an empty string when the field is cleared.
   */
  onChange?: (utcIso: string) => void;
  /** Helper text shown below the input when there is no error. */
  hint?: string;
  /** Validation error message. When set, the input is marked aria-invalid. */
  error?: string;
  /**
   * Minimum selectable datetime as a UTC ISO-8601 string.
   * Defaults to the current moment (prevents selecting dates in the past).
   */
  minUtc?: string;
  /**
   * Maximum selectable datetime as a UTC ISO-8601 string.
   */
  maxUtc?: string;
  /** Extra CSS class applied to the root wrapper div. */
  className?: string;
}

/**
 * Converts a UTC ISO string to the "YYYY-MM-DDTHH:mm" format that
 * <input type="datetime-local"> expects.
 */
function utcIsoToLocalDateTimeValue(utcIso: string): string {
  if (!utcIso) return "";
  const date = new Date(utcIso);
  if (isNaN(date.getTime())) return "";
  // Shift from UTC to local time, then format without timezone offset
  const localMs = date.getTime() - date.getTimezoneOffset() * 60_000;
  return new Date(localMs).toISOString().slice(0, 16);
}

/**
 * Converts a UTC ISO string to the datetime-local min/max attribute format.
 */
function utcIsoToMinMaxAttr(utcIso: string): string {
  return utcIsoToLocalDateTimeValue(utcIso);
}

export const DateTimeInput = forwardRef<HTMLInputElement, DateTimeInputProps>(
  function DateTimeInput(
    {
      label,
      value = "",
      onChange,
      hint,
      error,
      minUtc,
      maxUtc,
      id: externalId,
      className,
      disabled,
      ...rest
    },
    ref
  ) {
    const autoId = useId();
    const inputId = externalId ?? autoId;
    const hintId = `${inputId}-hint`;
    const errorId = `${inputId}-error`;
    const dstWarningId = `${inputId}-dst`;

    // Track DST warning separately so it doesn't interfere with the error prop
    const [dstWarning, setDstWarning] = useState(false);

    // The displayed local value is derived from the incoming UTC value
    const localValue = utcIsoToLocalDateTimeValue(value);

    // Recalculate DST warning whenever localValue changes
    useEffect(() => {
      setDstWarning(localValue ? isAmbiguousDstTransition(localValue) : false);
    }, [localValue]);

    // Human-readable timezone indicator: IANA name plus current UTC offset
    const timezoneLabel = (() => {
      const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const offsetMinutes = -new Date().getTimezoneOffset();
      const sign = offsetMinutes >= 0 ? "+" : "-";
      const abs = Math.abs(offsetMinutes);
      const hours = String(Math.floor(abs / 60)).padStart(2, "0");
      const minutes = String(abs % 60).padStart(2, "0");
      return `${tzName} (UTC${sign}${hours}:${minutes})`;
    })();

    // Compute default min: now (prevents selecting past dates)
    const defaultMinLocal = utcIsoToLocalDateTimeValue(new Date().toISOString());
    const minAttr = minUtc ? utcIsoToMinMaxAttr(minUtc) : defaultMinLocal;
    const maxAttr = maxUtc ? utcIsoToMinMaxAttr(maxUtc) : undefined;

    // Build aria-describedby from active descriptors
    const describedByIds = [
      error ? errorId : null,
      dstWarning ? dstWarningId : null,
      !error && hint ? hintId : null,
    ]
      .filter(Boolean)
      .join(" ");

    function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
      const raw = e.target.value;
      if (!raw) {
        onChange?.("");
        return;
      }
      // Convert local picker value to UTC before surfacing to the consumer.
      // The consumer always receives an ISO-8601 UTC string (e.g. "...Z"),
      // never a local-time value, so the backend stores the correct instant.
      const utcIso = localDateTimeToUtcIso(raw);
      onChange?.(utcIso);
    }

    /**
     * Keyboard operability for the custom datetime widget (WCAG 2.1 SC 2.1.1).
     *
     * Native <input type="datetime-local"> support for arrow keys varies across
     * browsers (and is absent in some), so we provide a fallback:
     *  - ArrowUp / ArrowDown: increment / decrement the focused date or time
     *    segment by one unit (day, month, year, hour, minute).
     *  - ArrowLeft / ArrowRight: move between segments.
     * When the browser already handles the key (i.e. it changed the value or
     * moved the selection), we do nothing so we never double-step.
     */
    function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
      const key = e.key;
      if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowRight") {
        return;
      }

      const input = e.currentTarget;

      // If the browser already handled the key (value changed or caret moved),
      // leave it alone.
      const valueBefore = input.value;
      const selectionBefore = input.selectionStart;

      // Determine which segment the caret is in for "YYYY-MM-DDTHH:mm".
      // Positions: 0-3 year, 5-6 month, 8-9 day, 11-12 hour, 14-15 minute.
      const caret = input.selectionStart ?? 0;
      const segment: "year" | "month" | "day" | "hour" | "minute" =
        caret <= 4
          ? "year"
          : caret <= 7
            ? "month"
            : caret <= 10
              ? "day"
              : caret <= 13
                ? "hour"
                : "minute";

      if (key === "ArrowLeft" || key === "ArrowRight") {
        // Move the caret to the start of the adjacent segment. The browser
        // usually does this natively; only intervene if the caret did not move.
        const segmentStarts = [0, 5, 8, 11, 14];
        const currentIndex = segmentStarts.findIndex((start, i) => {
          const end = i < segmentStarts.length - 1 ? segmentStarts[i + 1] - 1 : 16;
          return caret >= start && caret <= end;
        });
        const targetIndex =
          key === "ArrowLeft"
            ? Math.max(0, currentIndex - 1)
            : Math.min(segmentStarts.length - 1, currentIndex + 1);
        const targetPos = segmentStarts[targetIndex];

        // Let the browser handle it first; if it didn't move the caret, move it.
        requestAnimationFrame(() => {
          if (input.selectionStart === selectionBefore && input.value === valueBefore) {
            input.setSelectionRange(targetPos, targetPos);
          }
        });
        return;
      }

      // ArrowUp / ArrowDown: step the focused segment by one unit.
      const base = valueBefore || localValue || minAttr;
      if (!base) return;

      const [datePart, timePart = "00:00"] = base.split("T");
      const [yearStr, monthStr, dayStr] = datePart.split("-");
      const [hourStr, minuteStr] = timePart.split(":");

      const date = new Date(
        Number(yearStr),
        Number(monthStr) - 1,
        Number(dayStr),
        Number(hourStr),
        Number(minuteStr),
        0,
        0
      );
      if (isNaN(date.getTime())) return;

      const delta = key === "ArrowUp" ? 1 : -1;
      switch (segment) {
        case "year":
          date.setFullYear(date.getFullYear() + delta);
          break;
        case "month":
          date.setMonth(date.getMonth() + delta);
          break;
        case "day":
          date.setDate(date.getDate() + delta);
          break;
        case "hour":
          date.setHours(date.getHours() + delta);
          break;
        case "minute":
          date.setMinutes(date.getMinutes() + delta);
          break;
      }

      // Format back to the local "YYYY-MM-DDTHH:mm" value the input expects.
      const pad = (n: number) => String(n).padStart(2, "0");
      const nextLocal = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
        date.getDate()
      )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

      // Respect min/max bounds.
      if (minAttr && nextLocal < minAttr) return;
      if (maxAttr && nextLocal > maxAttr) return;

      e.preventDefault();
      onChange?.(localDateTimeToUtcIso(nextLocal));
    }

    return (
      <div className={[styles.wrapper, className].filter(Boolean).join(" ")}>
        <label className={styles.label} htmlFor={inputId}>
          {label}
        </label>

        <input
          {...rest}
          ref={ref}
          id={inputId}
          type="datetime-local"
          className={[styles.input, error ? styles.inputError : ""].filter(Boolean).join(" ")}
          value={localValue}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          min={minAttr}
          max={maxAttr}
          disabled={disabled}
          aria-invalid={!!error}
          aria-describedby={describedByIds || undefined}
          aria-required={rest.required}
        />

        {/* Timezone context — always visible so users understand the local offset */}
        <span className={styles.timezone} aria-live="polite">
          {timezoneLabel}
        </span>

        {/* DST ambiguity warning */}
        {dstWarning && (
          <span id={dstWarningId} className={styles.warning} role="alert">
            This time may not exist due to a Daylight Saving Time change. Please double-check your
            selection.
          </span>
        )}

        {/* Hint text — shown only when there is no error */}
        {hint && !error && (
          <span id={hintId} className={styles.hint}>
            {hint}
          </span>
        )}

        {/* Error message */}
        {error && (
          <span id={errorId} className={styles.errorMsg} role="alert">
            {error}
          </span>
        )}
      </div>
    );
  }
);

DateTimeInput.displayName = "DateTimeInput";
