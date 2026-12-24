"use client";

/**
 * Client-side driver for the deep-link claim page (Issue #701).
 *
 * Reads the `token` query parameter on mount, validates it against the API,
 * and renders the gift card or an error message accordingly.
 */

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Gift } from "@/types";
import { GiftCard } from "@/components/gift/GiftCard";
import styles from "./ClaimPageClient.module.css";

type ClaimState =
  { status: "loading" } | { status: "ready"; gift: Gift } | { status: "error"; message: string };

const SUPPORT_URL = "https://lumigift.com/help";

export function ClaimPageClient() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const [state, setState] = useState<ClaimState>({ status: "loading" });

  useEffect(() => {
    if (!token) {
      setState({
        status: "error",
        message: "No claim token found in this link. Please check the link and try again.",
      });
      return;
    }

    async function validateToken() {
      try {
        const res = await fetch(
          `/api/v1/claim/validate?token=${encodeURIComponent(token as string)}`,
          { cache: "no-store" }
        );
        const json = await res.json();

        if (!res.ok || !json.success) {
          // Distinguish expired from invalid
          const isExpired = json.code === "TOKEN_EXPIRED";
          setState({
            status: "error",
            message: isExpired
              ? "This claim link has expired. Please contact the sender or visit our support page for help."
              : (json.error ?? "This claim link is invalid. Please check the link and try again."),
          });
          return;
        }

        setState({ status: "ready", gift: json.data as Gift });
      } catch {
        setState({
          status: "error",
          message: "Unable to reach Lumigift. Please check your connection and try again.",
        });
      }
    }

    validateToken();
  }, [token]);

  if (state.status === "loading") {
    return <p className={styles.loading}>Opening your gift…</p>;
  }

  if (state.status === "error") {
    return (
      <div className={styles.errorBox} role="alert">
        <span className={styles.errorIcon}>🔒</span>
        <h1 className={styles.errorTitle}>Couldn&apos;t open this gift</h1>
        <p className={styles.errorMessage}>{state.message}</p>
        <a href={SUPPORT_URL} className={styles.supportLink}>
          Get help from Lumigift support →
        </a>
      </div>
    );
  }

  return <GiftCard gift={state.gift} perspective="recipient" />;
}
