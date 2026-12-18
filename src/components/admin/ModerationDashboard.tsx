"use client";

import { useCallback, useEffect, useState } from "react";
import type { ModerationAction, ModerationStatus } from "@/types";

interface ModerationReport {
  id: string;
  giftId: string;
  reporterId: string;
  reason: string;
  status: ModerationStatus;
  action?: ModerationAction;
  createdAt: string;
  giftStatus: string | null;
  giftMessage: string | null;
  senderId: string | null;
  senderName: string | null;
  senderEmail: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
}

type ActionableModerationAction = Exclude<ModerationAction, "removed">;

const ACTIONS: ReadonlyArray<{ action: ActionableModerationAction; label: string }> = [
  { action: "approved", label: "Approve report" },
  { action: "warned", label: "Warn sender" },
  { action: "cancelled", label: "Cancel gift" },
  { action: "banned", label: "Ban sender" },
];

const CANCELLABLE_STATUSES = new Set(["draft", "pending_payment", "funded", "locked", "unlocked"]);

async function responseError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: string;
    message?: string;
  } | null;
  return body?.error ?? body?.message ?? `Request failed (${response.status})`;
}

export default function ModerationDashboard() {
  const [reports, setReports] = useState<ModerationReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyReport, setBusyReport] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setError(null);
    try {
      const response = await fetch("/api/v1/admin/moderation", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as {
        success: boolean;
        data?: ModerationReport[];
        error?: string;
      };
      if (!payload.success || !payload.data) {
        throw new Error(payload.error ?? "Could not load reports.");
      }
      setReports(payload.data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load reports.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const actOnReport = async (report: ModerationReport, action: ActionableModerationAction) => {
    const confirmation =
      action === "cancelled"
        ? "Cancel this gift? Any captured payment will be refunded."
        : action === "banned"
          ? "Ban this sender? They will no longer be able to sign in or use authenticated services."
          : null;
    if (confirmation && !window.confirm(confirmation)) return;

    setBusyReport(report.id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/v1/admin/moderation", {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ reportId: report.id, action }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as {
        success: boolean;
        data?: { emailSent: boolean };
        error?: string;
      };
      if (!payload.success) throw new Error(payload.error ?? "Moderation action failed.");
      setNotice(
        payload.data?.emailSent === false
          ? "Action completed, but the sender notification email could not be delivered."
          : `${ACTIONS.find((item) => item.action === action)?.label} completed and sender notified.`
      );
      await loadReports();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Moderation action failed.");
    } finally {
      setBusyReport(null);
    }
  };

  const pendingReports = reports.filter((report) => report.status === "pending");

  if (loading) {
    return (
      <p role="status" className="py-12 text-center text-gray-600">
        Loading reports…
      </p>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">Pending reports</h2>
        <button
          type="button"
          onClick={() => void loadReports()}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Refresh
        </button>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          <p>{error}</p>
          <button
            type="button"
            className="mt-2 font-semibold underline"
            onClick={() => void loadReports()}
          >
            Try again
          </button>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="rounded-md bg-green-50 p-4 text-sm text-green-800">
          {notice}
        </p>
      ) : null}

      {pendingReports.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white px-5 py-10 text-center text-gray-600">
          No pending gift reports.
        </p>
      ) : (
        <ul className="space-y-4">
          {pendingReports.map((report) => (
            <li
              key={report.id}
              className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold text-gray-950">Gift {report.giftId}</h3>
                  <p className="mt-1 text-sm text-gray-600">
                    Reported {new Date(report.createdAt).toLocaleString()}
                    {report.giftStatus ? ` · Gift status: ${report.giftStatus}` : ""}
                  </p>
                </div>
                <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">
                  Pending
                </span>
              </div>

              <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
                <div>
                  <dt className="font-medium text-gray-700">Report reason</dt>
                  <dd className="mt-1 whitespace-pre-wrap text-gray-900">{report.reason}</dd>
                </div>
                <div>
                  <dt className="font-medium text-gray-700">Reporter</dt>
                  <dd className="mt-1 text-gray-900">
                    {report.reporterName || "Unknown"} · {report.reporterEmail || report.reporterId}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-gray-700">Sender</dt>
                  <dd className="mt-1 text-gray-900">
                    {report.senderName || "Unknown"} ·{" "}
                    {report.senderEmail || report.senderId || "Unavailable"}
                  </dd>
                </div>
                {report.giftMessage ? (
                  <div>
                    <dt className="font-medium text-gray-700">Gift message</dt>
                    <dd className="mt-1 whitespace-pre-wrap text-gray-900">{report.giftMessage}</dd>
                  </div>
                ) : null}
              </dl>

              <div className="mt-5 flex flex-wrap gap-2 border-t border-gray-100 pt-4">
                {ACTIONS.map(({ action, label }) => {
                  const disabled =
                    busyReport !== null ||
                    (action === "cancelled" && !CANCELLABLE_STATUSES.has(report.giftStatus ?? ""));
                  return (
                    <button
                      key={action}
                      type="button"
                      disabled={disabled}
                      onClick={() => void actOnReport(report, action)}
                      className={`rounded-md px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                        action === "banned"
                          ? "bg-red-700 text-white hover:bg-red-800"
                          : action === "cancelled"
                            ? "bg-orange-600 text-white hover:bg-orange-700"
                            : "border border-gray-300 bg-white text-gray-800 hover:bg-gray-50"
                      }`}
                    >
                      {busyReport === report.id ? "Working…" : label}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
