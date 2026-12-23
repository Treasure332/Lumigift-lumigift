"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useCsrf } from "@/hooks/useCsrf";
import styles from "./ThemeToggle.module.css";

type Theme = "dark" | "light";

const STORAGE_KEY = "theme";
const LIGHT_QUERY = "(prefers-color-scheme: light)";
/** Read by layout.tsx so the server can render the correct theme before paint. */
const COOKIE_NAME = "theme";
const COOKIE_MAX_AGE_S = 60 * 60 * 24 * 365;
/** Coalesce rapid toggles into one PATCH /api/v1/users/me request. */
const SYNC_DEBOUNCE_MS = 500;

/**
 * Reads the persisted theme from localStorage, if any.
 * Returns null when the user has never toggled (or the value is invalid).
 */
function getStoredTheme(): Theme | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "dark" || stored === "light" ? stored : null;
  } catch {
    return null;
  }
}

/**
 * Reads the OS colour-scheme preference.
 * Must only be called after mount (requires window).
 */
function getSystemTheme(): Theme {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
}

/**
 * Resolves the active theme on this device: a stored choice wins,
 * otherwise fall back to the OS preference.
 */
function getInitialTheme(): Theme {
  return getStoredTheme() ?? getSystemTheme();
}

/**
 * Persists the theme locally: localStorage for this device, and a cookie so
 * the server can render the correct `data-theme` on the next page load.
 */
function persistTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage may be unavailable (private mode, quota) — theme still applies.
  }
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE_NAME}=${theme}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}; SameSite=Lax${secure}`;
}

/**
 * ThemeToggle — switches between dark and light mode.
 *
 * Behaviour:
 * - On first mount, applies the local choice (localStorage, then OS preference).
 *   The server-rendered `data-theme` (from the cookie in layout.tsx) is already
 *   correct, so there is no flash of wrong theme.
 * - If signed in, the account's stored theme (users.preferences) overrides the
 *   local choice, so the preference follows the user across devices.
 * - Every change is written to localStorage + cookie immediately and synced to
 *   the profile via a debounced (500 ms) PATCH /api/v1/users/me.
 * - Renders a disabled placeholder until mounted to avoid a hydration mismatch.
 * - Keyboard accessible: standard <button>, full focus ring via globals.css.
 * - aria-label is updated dynamically to announce the *next* action.
 * - aria-pressed reflects the current state for AT users.
 */
export function ThemeToggle() {
  const [mounted, setMounted] = useState(false);
  const [theme, setTheme] = useState<Theme>("dark");
  const { csrfFetch } = useCsrf();

  const signedIn = useRef(false);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTheme = useRef<Theme | null>(null);

  // Sends the pending theme to the profile. Failures are non-fatal: the local
  // choice still applies and the next toggle will sync again.
  const flushSync = useCallback(() => {
    if (syncTimer.current) {
      clearTimeout(syncTimer.current);
      syncTimer.current = null;
    }
    const value = pendingTheme.current;
    pendingTheme.current = null;
    if (!value) return;
    csrfFetch("/api/v1/users/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: value }),
    }).catch(() => {});
  }, [csrfFetch]);

  const scheduleSync = useCallback(
    (value: Theme) => {
      if (!signedIn.current) return;
      pendingTheme.current = value;
      if (syncTimer.current) clearTimeout(syncTimer.current);
      syncTimer.current = setTimeout(flushSync, SYNC_DEBOUNCE_MS);
    },
    [flushSync]
  );

  // Sync theme state from DOM / localStorage on mount only.
  // Using `suppressHydrationWarning` on <html> in layout.tsx means the
  // server-rendered markup is accepted as-is; this effect corrects state.
  useEffect(() => {
    const t = getInitialTheme();
    setTheme(t);
    document.documentElement.setAttribute("data-theme", t);
    setMounted(true);
  }, []);

  // Load the account's theme (profile wins over local choice when signed in).
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/users/me", { credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        signedIn.current = true;
        const json = await res.json();
        const remote: unknown = json?.data?.user?.theme;
        if (cancelled || (remote !== "dark" && remote !== "light")) return;
        setTheme(remote);
        document.documentElement.setAttribute("data-theme", remote);
        persistTheme(remote);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Follow the OS preference while the user has no stored choice.
  useEffect(() => {
    if (!mounted) return;
    const mql = window.matchMedia(LIGHT_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      if (getStoredTheme() !== null) return;
      const next: Theme = event.matches ? "light" : "dark";
      setTheme(next);
      document.documentElement.setAttribute("data-theme", next);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [mounted]);

  // Don't drop a pending change if the toggle unmounts within the debounce window.
  useEffect(() => {
    return () => flushSync();
  }, [flushSync]);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    persistTheme(next);
    scheduleSync(next);
  }

  // Render a placeholder until mounted — the FOUC-prevention script in layout.tsx
  // and the server-rendered cookie theme already set `data-theme` before React
  // hydrates, so the page looks correct even while this component is invisible.
  if (!mounted) {
    return (
      <button
        className={styles.toggle}
        aria-label="Toggle colour theme"
        aria-pressed={false}
        disabled
        aria-hidden="true"
      />
    );
  }

  const isDark = theme === "dark";

  return (
    <button
      type="button"
      onClick={toggle}
      className={styles.toggle}
      aria-label={`Switch to ${isDark ? "light" : "dark"} mode`}
      aria-pressed={!isDark}
      title={`Switch to ${isDark ? "light" : "dark"} mode`}
    >
      {/* Icon is decorative — aria-label on the button carries the meaning */}
      <span aria-hidden="true">{isDark ? "☀️" : "🌙"}</span>
    </button>
  );
}
