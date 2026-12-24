"use client";

import { useEffect, useState } from "react";
import { useCsrf } from "@/hooks/useCsrf";
import styles from "./page.module.css";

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
  status: "pending" | "approved" | "rejected";
  rejectionReason: string | null;
  createdAt: string;
}

export default function AdminBusinessApplicationsPage() {
  const { csrfFetch } = useCsrf();
  const [applications, setApplications] = useState<Application[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/v1/admin/business-applications")
      .then(async (response) => {
        const json = (await response.json()) as {
          success: boolean;
          data?: Application[];
          error?: string;
        };
        if (!json.success) throw new Error(json.error ?? "Could not load applications");
        setApplications(json.data ?? []);
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "Could not load applications")
      )
      .finally(() => setLoading(false));
  }, []);

  async function review(applicationId: string, action: "approved" | "rejected") {
    if (action === "rejected" && !reasons[applicationId]?.trim()) {
      setError("A rejection reason is required");
      return;
    }

    setReviewingId(applicationId);
    setError(null);
    try {
      const response = await csrfFetch("/api/v1/admin/business-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          applicationId,
          action,
          rejectionReason: reasons[applicationId]?.trim() || undefined,
        }),
      });
      const json = (await response.json()) as {
        success: boolean;
        data?: Application;
        warning?: string;
        error?: string;
      };
      if (!json.success || !json.data) {
        throw new Error(json.error ?? "Application could not be reviewed");
      }
      const reviewed = json.data;
      setApplications((current) =>
        current.map((application) => (application.id === applicationId ? reviewed : application))
      );
      if (json.warning) setError(json.warning);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Application could not be reviewed");
    } finally {
      setReviewingId(null);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.container}>
        <h1>Business account applications</h1>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {loading && <p role="status">Loading applications…</p>}
        {!loading && applications.length === 0 && <p>No business applications yet.</p>}

        <ul className={styles.list}>
          {applications.map((application) => (
            <li key={application.id} className={styles.card}>
              <div className={styles.heading}>
                <div>
                  <h2>{application.companyName}</h2>
                  <p>{application.contactEmail}</p>
                </div>
                <span className={styles.status}>{application.status}</span>
              </div>
              <dl>
                <div>
                  <dt>Registration number</dt>
                  <dd>{application.registrationNumber}</dd>
                </div>
                <div>
                  <dt>Billing</dt>
                  <dd>
                    {application.billingInfo.billingName}, {application.billingInfo.address},{" "}
                    {application.billingInfo.city}, {application.billingInfo.country}
                    {application.billingInfo.taxId
                      ? ` · Tax ID ${application.billingInfo.taxId}`
                      : ""}
                  </dd>
                </div>
              </dl>

              {application.status === "pending" && (
                <div className={styles.actions}>
                  <label>
                    Rejection reason
                    <textarea
                      value={reasons[application.id] ?? ""}
                      onChange={(event) =>
                        setReasons((current) => ({
                          ...current,
                          [application.id]: event.target.value,
                        }))
                      }
                      maxLength={500}
                    />
                  </label>
                  <div className={styles.buttons}>
                    <button
                      type="button"
                      className={styles.approve}
                      onClick={() => review(application.id, "approved")}
                      disabled={reviewingId === application.id}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className={styles.reject}
                      onClick={() => review(application.id, "rejected")}
                      disabled={reviewingId === application.id}
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}

              {application.status === "rejected" && application.rejectionReason && (
                <p>Reason: {application.rejectionReason}</p>
              )}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
