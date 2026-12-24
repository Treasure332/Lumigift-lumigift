"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { useCsrf } from "@/hooks/useCsrf";
import { formatNGN } from "@/lib/currency";
import { formatUnlockDate } from "@/lib/dateFormat";
import styles from "./page.module.css";

/**
 * Invitation claim page (issue #723).
 *
 * A recipient who has never used Lumigift opens the one-time link from the SMS,
 * verifies ownership of their phone with an OTP, supplies a Stellar payout
 * key, and receives the USDC — without creating an account beforehand. The
 * account is provisioned server-side during the claim.
 */

type InvitationPreview = {
  giftId: string;
  recipientName: string;
  amountNgn: number;
  message?: string;
  unlockAt: string;
  status: string;
  expiresAt: string;
  maskedPhone: string;
};

type Step = "preview" | "verify" | "claimed";

const EXPLORER_BASE = "https://stellar.expert/explorer/testnet/tx";

export default function InvitationClaimPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token ?? "";

  const [step, setStep] = useState<Step>("preview");
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [otp, setOtp] = useState("");
  const [stellarKey, setStellarKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);

  const { csrfFetch } = useCsrf();

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    (async () => {
      const res = await fetch(`/api/v1/invitations/${encodeURIComponent(token)}`);
      const json = await res.json();
      if (cancelled) return;
      if (!json.success) {
        setError(json.error ?? "Invitation not found or expired");
        return;
      }
      setPreview(json.data as InvitationPreview);
    })().catch(() => {
      if (!cancelled) setError("Could not load this invitation");
    });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleSendOtp = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await csrfFetch(`/api/v1/invitations/${encodeURIComponent(token)}/otp`, {
        method: "POST",
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "Could not send the code");
      setStep("verify");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the code");
    } finally {
      setLoading(false);
    }
  }, [csrfFetch, token]);

  const handleClaim = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setClaiming(true);
      setError(null);
      try {
        const res = await csrfFetch(`/api/v1/invitations/${encodeURIComponent(token)}/claim`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ otp, recipientStellarKey: stellarKey }),
        });
        const json = await res.json();
        if (!json.success) throw new Error(json.error ?? "Claim failed");
        setTxHash(json.data.txHash as string);
        setStep("claimed");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Claim failed");
      } finally {
        setClaiming(false);
      }
    },
    [csrfFetch, otp, stellarKey, token]
  );

  if (step === "claimed") {
    return (
      <div className={styles.page}>
        <div className={`container container--sm ${styles.inner}`}>
          <div className="card">
            <h1 className={styles.title}>Gift claimed 🎉</h1>
            <p className={styles.subtitle}>Your USDC is on its way to your Stellar account.</p>
            {txHash && (
              <div className={styles.success} role="status">
                Claim transaction:{" "}
                <a href={`${EXPLORER_BASE}/${txHash}`} target="_blank" rel="noopener noreferrer">
                  {txHash.slice(0, 8)}…
                </a>
              </div>
            )}
            <p className={styles.footer}>
              A Lumigift account was created for your phone number — next time you can sign in with
              it directly.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={`container container--sm ${styles.inner}`}>
        <div className="card">
          <h1 className={styles.title}>Claim your gift</h1>

          {preview ? (
            <>
              <p className={styles.subtitle}>
                {preview.recipientName} received a Lumigift. Verify your phone to claim it — no
                account needed.
              </p>

              <div className={styles.preview}>
                <dl>
                  <dt>Amount</dt>
                  <dd>{formatNGN(preview.amountNgn)}</dd>
                  <dt>Unlocks</dt>
                  <dd>{formatUnlockDate(new Date(preview.unlockAt))}</dd>
                  {preview.message ? (
                    <>
                      <dt>Message</dt>
                      <dd>{preview.message}</dd>
                    </>
                  ) : null}
                </dl>
              </div>

              <p className={styles.expiry}>
                This claim link is valid once and expires{" "}
                {new Date(preview.expiresAt).toLocaleDateString("en-NG", { dateStyle: "long" })}.
              </p>
            </>
          ) : (
            <p className={styles.subtitle}>Loading your invitation…</p>
          )}

          {step === "preview" ? (
            <div className={styles.actions}>
              <Button onClick={handleSendOtp} loading={loading} disabled={!preview}>
                Send code to {preview ? preview.maskedPhone : "your phone"}
              </Button>
            </div>
          ) : (
            <form onSubmit={handleClaim} className={styles.form} noValidate aria-label="Claim form">
              <Input
                label="Verification code"
                type="text"
                inputMode="numeric"
                placeholder="6-digit code"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
                required
                autoComplete="one-time-code"
              />

              <Input
                label="Stellar public key (G…)"
                type="text"
                placeholder="G…"
                value={stellarKey}
                onChange={(e) => setStellarKey(e.target.value)}
                required
                autoComplete="off"
              />

              <Button type="submit" loading={claiming}>
                Claim Gift
              </Button>

              <button type="button" className={styles.linkButton} onClick={handleSendOtp}>
                Resend code
              </button>
            </form>
          )}

          {error && (
            <div className={styles.error} role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
