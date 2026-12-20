"use client";

import { useState } from "react";
import styles from "./FAQItem.module.css";

export interface FAQItemProps {
  id: string;
  question: string;
  answer: string | React.ReactNode;
  className?: string;
  /** Optional search query used to highlight matched substrings in the question and string answers. */
  highlight?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightText(text: string, query?: string): React.ReactNode {
  const term = query?.trim();
  if (!term) {
    return text;
  }

  const regex = new RegExp(`(${escapeRegExp(term)})`, "gi");
  const parts = text.split(regex);

  if (parts.length === 1) {
    return text;
  }

  return parts.map((part, index) =>
    part.toLowerCase() === term.toLowerCase() ? (
      <mark key={index} className={styles.highlight}>
        {part}
      </mark>
    ) : (
      <span key={index}>{part}</span>
    )
  );
}

export function FAQItem({
  id,
  question,
  answer,
  className,
  highlight,
}: FAQItemProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  const toggleExpanded = () => {
    setIsExpanded(!isExpanded);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggleExpanded();
    }
  };

  return (
    <div className={`${styles.item} ${className || ""}`}>
      <button
        className={styles.question}
        onClick={toggleExpanded}
        onKeyDown={handleKeyDown}
        aria-expanded={isExpanded}
        aria-controls={`faq-answer-${id}`}
        id={`faq-question-${id}`}
        type="button"
      >
        <span className={styles.questionText}>
          {highlightText(question, highlight)}
        </span>
        <span
          className={`${styles.icon} ${isExpanded ? styles.iconExpanded : ""}`}
          aria-hidden="true"
        >
          ▼
        </span>
      </button>

      <div
        className={`${styles.answer} ${isExpanded ? styles.answerExpanded : ""}`}
        id={`faq-answer-${id}`}
        aria-labelledby={`faq-question-${id}`}
        role="region"
      >
        <div className={styles.answerContent}>
          {typeof answer === "string" ? (
            <p>{highlightText(answer, highlight)}</p>
          ) : (
            answer
          )}
        </div>
      </div>
    </div>
  );
}
