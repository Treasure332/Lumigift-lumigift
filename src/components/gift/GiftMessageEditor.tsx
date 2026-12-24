"use client";

import { useRef, useState } from "react";
import { GIFT_MESSAGE_MAX_LENGTH } from "@/types/schemas";
import styles from "./GiftMessageEditor.module.css";

const EMOJIS = ["🎁", "🎉", "❤️", "😍", "🥹", "😊", "🌟", "🙏"];

interface GiftMessageEditorProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

export function GiftMessageEditor({ id, value, onChange, error }: GiftMessageEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selectionRef = useRef({ start: 0, end: 0 });
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);

  function rememberSelection() {
    const textarea = textareaRef.current;
    if (textarea) {
      selectionRef.current = {
        start: textarea.selectionStart,
        end: textarea.selectionEnd,
      };
    }
  }

  function insertText(fallbackText: string, before = "", after = "") {
    const { start, end } = selectionRef.current;
    const selected = value.slice(start, end);
    const inserted = selected || fallbackText;
    const replacement = `${before}${inserted}${after}`;
    const nextValue = `${value.slice(0, start)}${replacement}${value.slice(end)}`;

    if (nextValue.length > GIFT_MESSAGE_MAX_LENGTH) return;

    onChange(nextValue);
    const cursor = start + before.length + (selected ? selected.length : inserted.length);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(cursor, cursor);
      selectionRef.current = { start: cursor, end: cursor };
    });
  }

  function insertEmoji(emoji: string) {
    insertText(emoji);
    setEmojiPickerOpen(false);
  }

  return (
    <div className={styles.editor}>
      <label className="input-label" htmlFor={id}>
        Personal Message (optional)
      </label>
      <div className={styles.toolbar} role="group" aria-label="Message formatting">
        <button
          type="button"
          className={styles.toolButton}
          aria-label="Bold"
          title="Bold"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => insertText("", "**", "**")}
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className={styles.toolButton}
          aria-label="Italic"
          title="Italic"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => insertText("", "*", "*")}
        >
          <em>I</em>
        </button>
        <button
          type="button"
          className={styles.toolButton}
          aria-expanded={emojiPickerOpen}
          aria-label="Choose emoji"
          title="Choose emoji"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setEmojiPickerOpen((open) => !open)}
        >
          😊
        </button>
        {emojiPickerOpen && (
          <div className={styles.emojiPicker} role="group" aria-label="Emoji picker">
            {EMOJIS.map((emoji) => (
              <button
                type="button"
                key={emoji}
                className={styles.emojiButton}
                aria-label={`Insert ${emoji}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertEmoji(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>
      <textarea
        ref={textareaRef}
        id={id}
        className="input"
        rows={4}
        placeholder="Write something heartfelt…"
        value={value}
        maxLength={GIFT_MESSAGE_MAX_LENGTH}
        aria-describedby={`${id}-counter${error ? ` ${id}-error` : ""}`}
        aria-invalid={Boolean(error)}
        onChange={(event) => {
          onChange(event.target.value);
          selectionRef.current = {
            start: event.target.selectionStart,
            end: event.target.selectionEnd,
          };
        }}
        onSelect={rememberSelection}
      />
      {error && (
        <span id={`${id}-error`} className="input-error-msg">
          {error}
        </span>
      )}
      <p id={`${id}-counter`} className={styles.counter} aria-live="polite" aria-atomic="true">
        {value.length}/{GIFT_MESSAGE_MAX_LENGTH}
      </p>
    </div>
  );
}
