"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useCsrf } from "@/hooks/useCsrf";
import styles from "./page.module.css";

type ApplicationStatus = "pending" | "approved" | "rejected";

interface Application {
  id: string;
  companyName: string;
  registrationNumber: string;
  contactEmail: string;
  billingInfo: {
    billingName: string;
    address: string;
    city: string;
    country: string;
    taxId?: string;
  };
  status: ApplicationStatus;
  rejectionReason: string | null;
}

interface FormState {
  companyName: string;
  registrationNumber: string;
  contactEmail: string;
  billingName: string;
  address: string;
  city: string;
  country: string;
  taxId: string;
}

const EMPTY_FORM: FormState = {
  companyName: "",
  registrationNumber: "",
  contactEmail: "",
  billingName: "",
  address: "",
  city: "",
  country: "",
  taxId: "",
};

export default function BusinessOnboardingPage() {
  const { csrfFetch } = useCsrf();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [application, setApplication] = useState<Application | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/v1/business/applications")
      .then(async (response) => {
        const json = (await response.json()) as {
          success: boolean;
          data?: Application | null;
          error?: string;
        };
        if (!json.success) throw new Error(json.error ?? "Could not load application");
        setApplication(json.data ?? null);
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "Could not load application")
      )
      .finally(() => setLoading(false));
  }, []);

  function updateField(field: keyof FormState, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function continueStep(event: React.MouseEvent<HTMLButtonElement>) {
    if (event.currentTarget.form?.checkValidity()) {
      setStep((current) => Math.min(3, current + 1));
    } else {
      event.currentTarget.form?.reportValidity();
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const response = await csrfFetch("/api/v1/business/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyName: form.companyName,
          registrationNumber: form.registrationNumber,
          contactEmail: form.contactEmail,
          billingInfo: {
            billingName: form.billingName,
            address: form.address,
            city: form.city,
            country: form.country,
            taxId: form.taxId || undefined,
          },
        }),
      });
      const json = (await response.json()) as {
        success: boolean;
        data?: Application;
        error?: string;
      };
      if (!json.success || !json.data) {
        throw new Error(json.error ?? "Application could not be submitted");
      }
      setApplication(json.data);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Application could not be submitted");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <main className={styles.page}>
        <div className={styles.container} role="status">
          Loading business application…
        </div>
      </main>
    );
  }

  if (application?.status === "approved") {
    return (
      <main className={styles.page}>
        <section className={styles.container}>
          <p className={styles.eyebrow}>Business account approved</p>
          <h1>Welcome to Lumigift Business</h1>
          <p>Your account is approved and bulk gifting is ready.</p>
          <Link className={styles.primaryButton} href="/business/bulk-gifts">
            Create bulk gifts
          </Link>
        </section>
      </main>
    );
  }

  if (application?.status === "pending") {
    return (
      <main className={styles.page}>
        <section className={styles.container}>
          <p className={styles.eyebrow}>Application received</p>
          <h1>Your application is under review</h1>
          <p>We’ll email {application.contactEmail} when your business account is approved.</p>
        </section>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <section className={styles.container}>
        <p className={styles.eyebrow}>Lumigift Business</p>
        <h1>Set up your business account</h1>
        <p className={styles.intro}>Complete all three steps to apply for bulk gifting.</p>

        {application?.status === "rejected" && (
          <div className={styles.notice} role="alert">
            Your previous application was not approved.
            {application.rejectionReason ? ` ${application.rejectionReason}` : ""}
          </div>
        )}

        <div
          className={styles.progress}
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={3}
          aria-valuenow={step}
          aria-label={`Step ${step} of 3`}
        >
          Step {step} of 3
        </div>

        <form onSubmit={submit} className={styles.form}>
          {step === 1 && (
            <fieldset>
              <legend>Company details</legend>
              <label>
                Company name
                <input
                  value={form.companyName}
                  onChange={(event) => updateField("companyName", event.target.value)}
                  required
                  minLength={2}
                  maxLength={160}
                />
              </label>
              <label>
                Registration number
                <input
                  value={form.registrationNumber}
                  onChange={(event) => updateField("registrationNumber", event.target.value)}
                  required
                  minLength={2}
                  maxLength={80}
                />
              </label>
            </fieldset>
          )}

          {step === 2 && (
            <fieldset>
              <legend>Contact</legend>
              <label>
                Contact email
                <input
                  type="email"
                  value={form.contactEmail}
                  onChange={(event) => updateField("contactEmail", event.target.value)}
                  required
                  maxLength={254}
                />
              </label>
            </fieldset>
          )}

          {step === 3 && (
            <fieldset>
              <legend>Billing information</legend>
              <label>
                Billing name
                <input
                  value={form.billingName}
                  onChange={(event) => updateField("billingName", event.target.value)}
                  required
                  minLength={2}
                  maxLength={160}
                />
              </label>
              <label>
                Address
                <input
                  value={form.address}
                  onChange={(event) => updateField("address", event.target.value)}
                  required
                  minLength={3}
                  maxLength={240}
                />
              </label>
              <div className={styles.row}>
                <label>
                  City
                  <input
                    value={form.city}
                    onChange={(event) => updateField("city", event.target.value)}
                    required
                    minLength={2}
                    maxLength={120}
                  />
                </label>
                <label>
                  Country
                  <input
                    value={form.country}
                    onChange={(event) => updateField("country", event.target.value)}
                    required
                    minLength={2}
                    maxLength={120}
                  />
                </label>
              </div>
              <label>
                Tax ID <span className={styles.optional}>(optional)</span>
                <input
                  value={form.taxId}
                  onChange={(event) => updateField("taxId", event.target.value)}
                  maxLength={80}
                />
              </label>
            </fieldset>
          )}

          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}

          <div className={styles.actions}>
            {step > 1 && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setStep(step - 1)}
              >
                Back
              </button>
            )}
            {step < 3 ? (
              <button type="button" className={styles.primaryButton} onClick={continueStep}>
                Continue
              </button>
            ) : (
              <button type="submit" className={styles.primaryButton} disabled={submitting}>
                {submitting ? "Submitting…" : "Submit application"}
              </button>
            )}
          </div>
        </form>
      </section>
    </main>
  );
}
