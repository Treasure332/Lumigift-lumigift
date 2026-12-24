"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BLANK_TEMPLATE,
  GIFT_OCCASION_TYPES,
  type GiftOccasionType,
  type GiftTemplate,
} from "@/lib/giftTemplates";
import styles from "./TemplateSelector.module.css";

interface TemplateSelectorProps {
  onSelect: (template: GiftTemplate) => void;
}

const OCCASION_LABELS: Record<GiftOccasionType, string> = {
  anniversary: "Anniversary",
  birthday: "Birthday",
  christmas: "Christmas",
  eid: "Eid",
  graduation: "Graduation",
  housewarming: "Housewarming",
  new_baby: "New Baby",
  thank_you: "Thank You",
  valentines: "Valentine’s Day",
  wedding: "Wedding",
};

function selectedOccasionType(value: string): GiftOccasionType | "all" {
  return GIFT_OCCASION_TYPES.find((type) => type === value) ?? "all";
}

export function TemplateSelector({ onSelect }: TemplateSelectorProps) {
  const [occasionType, setOccasionType] = useState<GiftOccasionType | "all">("all");
  const [templates, setTemplates] = useState<GiftTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const fetchTemplates = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      const filter = occasionType === "all" ? "" : `?occasionType=${occasionType}`;
      try {
        const response = await fetch(`/api/v1/gifts/templates${filter}`, { signal });
        const result = (await response.json()) as {
          success: boolean;
          data?: GiftTemplate[];
          error?: string;
        };
        if (!response.ok || !result.success || !Array.isArray(result.data)) {
          throw new Error(result.error ?? "Could not load gift message templates.");
        }
        setTemplates(result.data);
      } catch (fetchError) {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") return;
        setError(
          fetchError instanceof Error
            ? fetchError.message
            : "Could not load gift message templates."
        );
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [occasionType]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchTemplates(controller.signal);
    return () => controller.abort();
  }, [fetchTemplates, retry]);

  return (
    <div className={styles.wrapper}>
      <h2 className={styles.title}>Choose an Occasion</h2>
      <p className={styles.subtitle}>Pick a template to get started, or create a custom gift.</p>
      <label className={styles.filterLabel} htmlFor="template-occasion-filter">
        Filter by occasion
        <select
          id="template-occasion-filter"
          className={styles.filter}
          value={occasionType}
          onChange={(event) => setOccasionType(selectedOccasionType(event.currentTarget.value))}
        >
          <option value="all">All occasions</option>
          {GIFT_OCCASION_TYPES.map((type) => (
            <option key={type} value={type}>
              {OCCASION_LABELS[type]}
            </option>
          ))}
        </select>
      </label>
      {loading && (
        <p role="status" aria-live="polite">
          Loading gift messages…
        </p>
      )}
      {error && (
        <div role="alert" className={styles.loadError}>
          <p>{error}</p>
          <button type="button" onClick={() => setRetry((count) => count + 1)}>
            Try again
          </button>
        </div>
      )}
      {!loading && !error && templates.length === 0 && (
        <p>No templates are available for this occasion yet.</p>
      )}
      <div className={styles.grid}>
        {!loading &&
          !error &&
          templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              className={styles.card}
              onClick={() => onSelect(tpl)}
            >
              <span className={styles.emoji}>{tpl.emoji}</span>
              <span className={styles.label}>{tpl.occasion}</span>
              {tpl.suggestedMessage && (
                <span className={styles.preview}>{tpl.suggestedMessage}</span>
              )}
            </button>
          ))}
        <button type="button" className={styles.card} onClick={() => onSelect(BLANK_TEMPLATE)}>
          <span className={styles.emoji}>{BLANK_TEMPLATE.emoji}</span>
          <span className={styles.label}>{BLANK_TEMPLATE.occasion}</span>
        </button>
      </div>
    </div>
  );
}
