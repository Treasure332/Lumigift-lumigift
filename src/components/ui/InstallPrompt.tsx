'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: 'accepted' | 'dismissed';
    platform: string;
  }>;
  prompt: () => Promise<void>;
}

const DISMISS_UNTIL_KEY = 'pwa_install_dismiss_until';
const DISMISS_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const GIFT_ACTIVITY_KEY = 'pwa_gift_activity';

function trackEvent(name: string, params?: Record<string, unknown>): void {
  try {
    if (typeof window === 'undefined') return;
    const w = window as unknown as {
      gtag?: (...args: unknown[]) => void;
      dataLayer?: unknown[];
    };
    if (typeof w.gtag === 'function') {
      w.gtag('event', name, params);
    } else if (Array.isArray(w.dataLayer)) {
      w.dataLayer.push({ event: name, ...params });
    }
  } catch {
    // Analytics must never break the UI.
  }
}

function readNumber(key: string): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeValue(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (private mode, quota, etc.).
  }
}

function readGiftActivity(): boolean {
  try {
    return window.localStorage.getItem(GIFT_ACTIVITY_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeGiftActivity(): void {
  writeValue(GIFT_ACTIVITY_KEY, 'true');
}

export function markGiftActivity(): void {
  if (typeof window === 'undefined') return;
  writeGiftActivity();
  try {
    window.dispatchEvent(new Event('pwa-gift-activity'));
  } catch {
    // Ignore dispatch errors.
  }
}

export interface InstallPromptContextValue {
  /** True when the browser has provided a deferred install prompt. */
  canInstall: boolean;
  /** True when the user has sent or claimed at least one gift. */
  hasGiftActivity: boolean;
  /** True when the user dismissed the prompt within the last 30 days. */
  isDismissed: boolean;
  /** Trigger the native install prompt. Resolves to the user's choice. */
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  /** Dismiss the prompt for 30 days. */
  dismissInstall: () => void;
}

const InstallPromptContext = createContext<InstallPromptContextValue | null>(
  null,
);

export function InstallPromptProvider({ children }: { children: ReactNode }) {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [hasGiftActivity, setHasGiftActivity] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);
  const deferredRef = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    setHasGiftActivity(readGiftActivity());
    const dismissUntil = readNumber(DISMISS_UNTIL_KEY);
    setIsDismissed(dismissUntil > Date.now());

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      const promptEvent = event as BeforeInstallPromptEvent;
      deferredRef.current = promptEvent;
      setDeferredPrompt(promptEvent);
    };

    const handleAppInstalled = () => {
      trackEvent('pwa_install', { outcome: 'installed' });
      deferredRef.current = null;
      setDeferredPrompt(null);
    };

    const handleGiftActivity = () => {
      setHasGiftActivity(readGiftActivity());
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('pwa-gift-activity', handleGiftActivity);

    return () => {
      window.removeEventListener(
        'beforeinstallprompt',
        handleBeforeInstallPrompt,
      );
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('pwa-gift-activity', handleGiftActivity);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    const promptEvent = deferredRef.current;
    if (!promptEvent) return 'unavailable' as const;

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      trackEvent('pwa_install', {
        outcome: choice.outcome,
        platform: choice.platform,
      });
      return choice.outcome;
    } catch {
      trackEvent('pwa_install', { outcome: 'error' });
      return 'dismissed' as const;
    } finally {
      deferredRef.current = null;
      setDeferredPrompt(null);
    }
  }, []);

  const dismissInstall = useCallback(() => {
    writeValue(DISMISS_UNTIL_KEY, String(Date.now() + DISMISS_DURATION_MS));
    trackEvent('pwa_install_dismissed');
    setIsDismissed(true);
  }, []);

  const value = useMemo<InstallPromptContextValue>(
    () => ({
      canInstall: deferredPrompt !== null,
      hasGiftActivity,
      isDismissed,
      promptInstall,
      dismissInstall,
    }),
    [deferredPrompt, hasGiftActivity, isDismissed, promptInstall, dismissInstall],
  );

  return (
    <InstallPromptContext.Provider value={value}>
      {children}
    </InstallPromptContext.Provider>
  );
}

export function useInstallPrompt(): InstallPromptContextValue {
  const ctx = useContext(InstallPromptContext);
  if (!ctx) {
    throw new Error(
      'useInstallPrompt must be used within an InstallPromptProvider',
    );
  }
  return ctx;
}
</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>