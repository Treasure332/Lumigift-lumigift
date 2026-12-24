"use client";

import { useState, useCallback, useId } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuthGuard } from "@/hooks/useAuthGuard";
import { SUPPORTED_LOCALES, useTranslation } from "@/i18n";
import type { ApiResponse } from "@/types";
import { formatUSDC } from "@/lib/currency";
import styles from "./page.module.css";

// ─── Types ────────────────────────────────────────────────────────────────────

interface UserProfile {
  id: string;
  phone: string;
  displayName: string | null;
  email?: string | null;
}

interface NotificationPreferenceEntry {
  channel: "sms" | "email" | "push";
  category: "security" | "lifecycle" | "marketing";
  enabled: boolean;
}

interface UserMeResponse {
  user: UserProfile;
  notificationPreferences: NotificationPreferenceEntry[];
}

interface UserStats {
  giftsSent: number;
  totalUsdcGifted: string;
  memberSince: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Masks a phone number so only the last 4 digits are visible.
 * e.g. "+2348012345678" → "+234 ••••5678"
 */
function maskPhone(phone: string): string {
  if (phone.length <= 4) return phone;
  const last4 = phone.slice(-4);
  const prefix = phone.slice(0, phone.length - 8);
  return `${prefix} ••••${last4}`;
}

const CATEGORY_LABELS: Record<string, string> = {
  security: "Security alerts",
  lifecycle: "Gift updates",
  marketing: "Promotions & news",
};

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  security: "OTP codes and suspicious-login alerts — always on.",
  lifecycle: "Notifications when your gifts are funded, unlocked, or claimed.",
  marketing: "New features, promotions, and Lumigift news.",
};

const CHANNEL_LABELS: Record<string, string> = {
  sms: "SMS",
  email: "Email",
  push: "Push",
};

interface ReferralCodeResponse {
  referralCode: string;
  bonusNgn: number;
}

interface ReferralStatsResponse {
  referralCount: number;
  pendingRewardsNgn: number;
  paidRewardsNgn: number;
}

async function fetchReferralCode(): Promise<ReferralCodeResponse> {
  const res = await fetch("/api/v1/referrals/code");
  const json: ApiResponse<ReferralCodeResponse> = await res.json();
  if (!json.success)
    throw new Error((json as { error?: string }).error ?? "Failed to load referral code");
  return json.data;
}

async function fetchReferralStats(): Promise<ReferralStatsResponse> {
  const res = await fetch("/api/v1/referrals/stats");
  const json: ApiResponse<ReferralStatsResponse> = await res.json();
  if (!json.success)
    throw new Error((json as { error?: string }).error ?? "Failed to load referral stats");
  return json.data;
}

async function fetchMe(): Promise<UserMeResponse> {
  const res = await fetch("/api/v1/users/me");
  const json: ApiResponse<UserMeResponse> = await res.json();
  if (!json.success)
    throw new Error((json as { error?: string }).error ?? "Failed to load profile");
  return json.data;
}

async function fetchUserStats(): Promise<UserStats> {
  const res = await fetch("/api/v1/users/me/stats");
  const json: ApiResponse<UserStats> = await res.json();
  if (!json.success)
    throw new Error((json as { error?: string }).error ?? "Failed to load profile stats");
  return json.data;
}

async function patchNotificationPreference(entry: NotificationPreferenceEntry): Promise<void> {
  const res = await fetch("/api/v1/notifications", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preferences: [entry] }),
  });
  const json: ApiResponse<unknown> = await res.json();
  if (!json.success)
    throw new Error((json as { error?: string }).error ?? "Failed to update preference");
}

// ─── Sub-component: Toggle ────────────────────────────────────────────────────

interface ToggleProps {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  "aria-label": string;
}

function Toggle({ id, checked, disabled, onChange, "aria-label": ariaLabel }: ToggleProps) {
  return (
    <label className={styles.toggle} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        className={styles.toggleInput}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={ariaLabel}
      />
      <span className={styles.toggleTrack} aria-hidden="true" />
    </label>
  );
}

// ─── Sub-component: Preference row ────────────────────────────────────────────

interface PrefRowProps {
  entry: NotificationPreferenceEntry;
  onToggle: (entry: NotificationPreferenceEntry, enabled: boolean) => void;
  saving: boolean;
  error: string | null;
}

function PrefRow({ entry, onToggle, saving, error }: PrefRowProps) {
  const id = useId();
  const isMandatory = entry.category === "security";
  const toggleId = `${id}-toggle`;
  const errorId = `${id}-error`;

  return (
    <div className={styles.prefRow}>
      <div className={styles.prefInfo}>
        <span className={styles.prefLabel}>
          {CHANNEL_LABELS[entry.channel]} — {CATEGORY_LABELS[entry.category]}
        </span>
        <span className={styles.prefDesc}>{CATEGORY_DESCRIPTIONS[entry.category]}</span>
        {isMandatory && (
          <span className={styles.prefMandatory} aria-live="polite">
            Always enabled — cannot be turned off
          </span>
        )}
        {error && (
          <span id={errorId} className={styles.errorBanner} role="alert" aria-live="assertive">
            {error}
          </span>
        )}
      </div>
      <Toggle
        id={toggleId}
        checked={entry.enabled}
        disabled={isMandatory || saving}
        onChange={(checked) => onToggle(entry, checked)}
        aria-label={`${isMandatory ? "Always enabled: " : ""}${CHANNEL_LABELS[entry.channel]} notifications for ${CATEGORY_LABELS[entry.category]}`}
      />
    </div>
  );
}

// ─── Sub-component: Referral invite ───────────────────────────────────────────

function formatNgn(amount: number): string {
  return `₦${amount.toLocaleString("en-NG")}`;
}

function ReferralSection() {
  const [copied, setCopied] = useState(false);

  const codeQuery = useQuery<ReferralCodeResponse, Error>({
    queryKey: ["referrals", "code"],
    queryFn: fetchReferralCode,
    retry: false,
  });

  const statsQuery = useQuery<ReferralStatsResponse, Error>({
    queryKey: ["referrals", "stats"],
    queryFn: fetchReferralStats,
    retry: false,
    enabled: codeQuery.isSuccess,
  });

  // Programme disabled or unavailable: hide the section entirely.
  if (!codeQuery.data) return null;

  const { referralCode, bonusNgn } = codeQuery.data;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const inviteLink = `${origin}/auth/register?ref=${encodeURIComponent(referralCode)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className={styles.section} aria-labelledby="profile-referral-heading">
      <h2 className={styles.sectionTitle} id="profile-referral-heading">
        Invite friends
      </h2>
      <p className={styles.prefDesc}>
        When a friend funds their first gift, you both receive {formatNgn(bonusNgn)} credit.
      </p>
      <dl>
        <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
          <dt className={styles.label}>Your code</dt>
          <dd className={styles.inviteCode}>{referralCode}</dd>
        </div>
        <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
          <dt className={styles.label}>Invite link</dt>
          <dd className={styles.inviteLink}>{inviteLink}</dd>
        </div>
        {statsQuery.data && (
          <>
            <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
              <dt className={styles.label}>Referrals</dt>
              <dd className={styles.value}>{statsQuery.data.referralCount}</dd>
            </div>
            <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
              <dt className={styles.label}>Pending rewards</dt>
              <dd className={styles.value}>{formatNgn(statsQuery.data.pendingRewardsNgn)}</dd>
            </div>
            <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
              <dt className={styles.label}>Paid rewards</dt>
              <dd className={styles.value}>{formatNgn(statsQuery.data.paidRewardsNgn)}</dd>
            </div>
          </>
        )}
      </dl>
      <div className={styles.inviteActions}>
        <button type="button" className="btn btn--secondary" onClick={handleCopy}>
          {copied ? "Link copied" : "Copy invite link"}
        </button>
      </div>
    </section>
  );
}

// ─── Skeleton loading ─────────────────────────────────────────────────────────

function ProfileSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading profile">
      <span className="sr-only" role="status" aria-live="polite">
        Loading your profile…
      </span>
      <div className={styles.section} aria-hidden="true">
        <div className={`${styles.bone} ${styles.skeletonLine} ${styles["skeletonLine--sm"]}`} />
        <div className={`${styles.bone} ${styles.skeletonLine} ${styles["skeletonLine--md"]}`} />
        <div className={`${styles.bone} ${styles.skeletonLine} ${styles["skeletonLine--lg"]}`} />
      </div>
      <div className={styles.section} aria-hidden="true">
        <div className={`${styles.bone} ${styles.skeletonLine} ${styles["skeletonLine--sm"]}`} />
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className={`${styles.bone} ${styles.skeletonLine} ${styles["skeletonLine--lg"]}`}
          />
        ))}
      </div>
    </div>
  );
}

// ─── Main page component ──────────────────────────────────────────────────────

export default function ProfilePage() {
  const { status: authStatus } = useAuthGuard();
  const queryClient = useQueryClient();
  const { locale, setLocale } = useTranslation();

  // Track per-preference save errors (key: "channel:category")
  const [prefErrors, setPrefErrors] = useState<Record<string, string>>({});

  const { data, status, error, refetch } = useQuery<UserMeResponse, Error>({
    queryKey: ["users", "me"],
    queryFn: fetchMe,
    enabled: authStatus === "authenticated",
  });

  const {
    data: stats,
    status: statsStatus,
    error: statsError,
    refetch: refetchStats,
  } = useQuery<UserStats, Error>({
    queryKey: ["users", "me", "stats"],
    queryFn: fetchUserStats,
    enabled: authStatus === "authenticated",
  });

  const { mutate: savePreference } = useMutation<
    void,
    Error,
    NotificationPreferenceEntry,
    { previousData: UserMeResponse | undefined }
  >({
    mutationFn: patchNotificationPreference,

    // Optimistic update
    onMutate: async (updated) => {
      await queryClient.cancelQueries({ queryKey: ["users", "me"] });
      const previousData = queryClient.getQueryData<UserMeResponse>(["users", "me"]);

      queryClient.setQueryData<UserMeResponse>(["users", "me"], (old) => {
        if (!old) return old;
        return {
          ...old,
          notificationPreferences: old.notificationPreferences.map((p) =>
            p.channel === updated.channel && p.category === updated.category
              ? { ...p, enabled: updated.enabled }
              : p
          ),
        };
      });

      // Clear any existing error for this preference
      const key = `${updated.channel}:${updated.category}`;
      setPrefErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });

      return { previousData };
    },

    // Rollback on error
    onError: (err, updated, context) => {
      if (context?.previousData) {
        queryClient.setQueryData(["users", "me"], context.previousData);
      }
      const key = `${updated.channel}:${updated.category}`;
      setPrefErrors((prev) => ({ ...prev, [key]: err.message }));
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["users", "me"] });
    },
  });

  const handleToggle = useCallback(
    (entry: NotificationPreferenceEntry, enabled: boolean) => {
      savePreference({ ...entry, enabled });
    },
    [savePreference]
  );

  // ── Auth guard loading ───────────────────────────────────────────────────
  if (authStatus === "loading") {
    return (
      <div className={styles.page}>
        <div className="container container--sm">
          <h1 className={styles.title}>Profile</h1>
          <ProfileSkeleton />
        </div>
      </div>
    );
  }

  // ── Data loading ─────────────────────────────────────────────────────────
  if (status === "pending") {
    return (
      <div className={styles.page}>
        <div className="container container--sm">
          <h1 className={styles.title}>Profile</h1>
          <ProfileSkeleton />
        </div>
      </div>
    );
  }

  // ── Error state ──────────────────────────────────────────────────────────
  if (status === "error") {
    return (
      <div className={styles.page}>
        <div className="container container--sm">
          <h1 className={styles.title}>Profile</h1>
          <div className={styles.error} role="alert">
            <p className={styles.errorMessage}>
              {error?.message ?? "Failed to load your profile. Please try again."}
            </p>
            <button
              className="btn btn--secondary"
              onClick={() => refetch()}
              aria-label="Retry loading profile"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { user, notificationPreferences } = data!;
  const maskedPhone = maskPhone(user.phone);

  return (
    <div className={styles.page}>
      <div className="container container--sm">
        <h1 className={styles.title}>Profile</h1>

        {/* ── Account details ─────────────────────────────────────────────── */}
        <section className={styles.section} aria-labelledby="profile-account-heading">
          <h2 className={styles.sectionTitle} id="profile-account-heading">
            Account details
          </h2>
          <dl>
            <div className={styles.profileRow}>
              <dt className={styles.label}>Phone number</dt>
              <dd
                className={`${styles.value} ${styles.maskedPhone}`}
                aria-label={`Phone number ending in ${user.phone.slice(-4)}`}
              >
                {maskedPhone}
              </dd>
            </div>
            {user.displayName && (
              <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
                <dt className={styles.label}>Name</dt>
                <dd className={styles.value}>{user.displayName}</dd>
              </div>
            )}
            {user.email && (
              <div className={styles.profileRow} style={{ marginTop: "var(--space-4)" }}>
                <dt className={styles.label}>Email</dt>
                <dd className={styles.value}>{user.email}</dd>
              </div>
            )}
          </dl>
        </section>

        {/* ── Referral invite ─────────────────────────────────────────────── */}
        <ReferralSection />

        <section className={styles.section} aria-labelledby="profile-stats-heading">
          <h2 className={styles.sectionTitle} id="profile-stats-heading">
            Your giving stats
          </h2>
          {statsStatus === "pending" && (
            <p role="status" aria-live="polite">
              Loading your giving stats…
            </p>
          )}
          {statsStatus === "error" && (
            <div className={styles.statsError} role="alert">
              <p>{statsError?.message ?? "Failed to load your giving stats."}</p>
              <button className="btn btn--secondary" onClick={() => refetchStats()}>
                Retry
              </button>
            </div>
          )}
          {statsStatus === "success" && stats && (
            <dl className={styles.statsGrid}>
              <div className={styles.statCard}>
                <dt className={styles.statLabel}>Gifts sent</dt>
                <dd className={styles.statValue}>{stats.giftsSent.toLocaleString()}</dd>
              </div>
              <div className={styles.statCard}>
                <dt className={styles.statLabel}>Total USDC gifted</dt>
                <dd className={styles.statValue}>{formatUSDC(stats.totalUsdcGifted)}</dd>
              </div>
              <div className={styles.statCard}>
                <dt className={styles.statLabel}>Member since</dt>
                <dd className={styles.statValue}>
                  <time dateTime={stats.memberSince}>
                    {new Intl.DateTimeFormat(undefined, {
                      year: "numeric",
                      month: "long",
                      day: "numeric",
                      timeZone: "UTC",
                    }).format(new Date(stats.memberSince))}
                  </time>
                </dd>
              </div>
            </dl>
          )}
        </section>

        {/* ── Notification preferences ─────────────────────────────────────── */}
        <section className={styles.section} aria-labelledby="profile-prefs-heading">
          <h2 className={styles.sectionTitle} id="profile-prefs-heading">
            Notification preferences
          </h2>
          <div
            className={styles.prefsGrid}
            role="list"
            aria-label="Notification preference toggles"
          >
            {notificationPreferences.map((entry) => {
              const key = `${entry.channel}:${entry.category}`;
              return (
                <div key={key} role="listitem">
                  <PrefRow
                    entry={entry}
                    onToggle={handleToggle}
                    saving={false}
                    error={prefErrors[key] ?? null}
                  />
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
