"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useCsrf } from "@/hooks/useCsrf";
import styles from "./page.module.css";

interface Application {
  status: "pending" | "approved" | "rejected";
}

export default function BulkGiftsPage() {
  const { csrfFetch } = useCsrf();
  const [application, setApplication] = useState<Application | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/v1/business/applications")
      .then(async (response) => {
        const json = (await response.json()) as {
          success: boolean;
          data?: Application | null;
          error?: string;
        };
        if (!json.success) throw new Error(json.error ?? "Could not verify approval");
        setApplication(json.data ?? null);
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "Could not verify approval")
      )
      .finally(() => setLoading(false));
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setResult(null);

    const fileInput = event.currentTarget.elements.namedItem("csv") as HTMLInputElement | null;
    const file = fileInput?.files?.[0];
    if (!file) {
      setError("Choose a recipients CSV file");
      setSubmitting(false);
      return;
    }

    try {
      const body = new FormData();
      body.append("file", file);
      const response = await csrfFetch("/api/v1/business/bulk-gifts", {
        method: "POST",
        body,
      });
      const json = (await response.json()) as {
        success: boolean;
        data?: { recipients: number; paymentUrl: string };
        error?: string;
      };
      if (!json.success || !json.data) {
        throw new Error(json.error ?? "Bulk gift order could not be created");
      }
      setResult(`${json.data.recipients} recipients added. Continue to payment.`);
      window.location.assign(json.data.paymentUrl);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Bulk gift order could not be created");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <main className={styles.page}>
        <div className={styles.container} role="status">
          Checking business account approval…
        </div>
      </main>
    );
  }

  if (application?.status !== "approved") {
    return (
      <main className={styles.page}>
        <section className={styles.container}>
          <h1>Bulk gifting is not available yet</h1>
          <p>Submit your business application and wait for approval before creating bulk gifts.</p>
          <Link className={styles.button} href="/business/onboarding">
            View business application
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <section className={styles.container}>
        <p className={styles.eyebrow}>Lumigift Business</p>
        <h1>Create bulk gifts</h1>
        <p>
          Upload a CSV containing recipientName, recipientPhone, amountNgn, unlockAt, and optional
          message.
        </p>

        <form onSubmit={submit} className={styles.form}>
          <label htmlFor="csv">Recipients CSV</label>
          <input id="csv" name="csv" type="file" accept=".csv,text/csv" required />
          <button type="submit" className={styles.button} disabled={submitting}>
            {submitting ? "Creating order…" : "Create bulk gift order"}
          </button>
        </form>

        {result && <p role="status">{result}</p>}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
