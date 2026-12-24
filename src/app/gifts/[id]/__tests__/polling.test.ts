import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Helper mirroring the polling logic used by the gift detail page.
 * Returns the refetchInterval value for React Query based on the gift status
 * and the current document visibility.
 */
const POLL_INTERVAL_MS = 30_000;

const TRANSITIONAL_STATUSES = ['pending_payment', 'locked'] as const;
const TERMINAL_STATUSES = ['claimed', 'expired', 'cancelled'] as const;

type GiftStatus =
  | (typeof TRANSITIONAL_STATUSES)[number]
  | (typeof TERMINAL_STATUSES)[number]
  | string;

function getRefetchInterval(
  status: GiftStatus | undefined,
  isVisible: boolean,
): number | false {
  if (!status) return false;
  if (!TRANSITIONAL_STATUSES.includes(status as (typeof TRANSITIONAL_STATUSES)[number])) {
    return false;
  }
  if (!isVisible) return false;
  return POLL_INTERVAL_MS;
}

describe('gift detail polling (issue #718)', () => {
  let visibilityState: DocumentVisibilityState;

  const setVisibility = (state: DocumentVisibilityState) => {
    visibilityState = state;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    visibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('refetchInterval for transitional states', () => {
    it('returns 30_000 for pending_payment when tab is visible', () => {
      expect(getRefetchInterval('pending_payment', true)).toBe(30_000);
    });

    it('returns 30_000 for locked when tab is visible', () => {
      expect(getRefetchInterval('locked', true)).toBe(30_000);
    });
  });

  describe('refetchInterval for terminal states', () => {
    it('returns false for claimed', () => {
      expect(getRefetchInterval('claimed', true)).toBe(false);
    });

    it('returns false for expired', () => {
      expect(getRefetchInterval('expired', true)).toBe(false);
    });

    it('returns false for cancelled', () => {
      expect(getRefetchInterval('cancelled', true)).toBe(false);
    });
  });

  describe('Page Visibility API integration', () => {
    it('pauses polling when tab is hidden', () => {
      expect(getRefetchInterval('locked', true)).toBe(30_000);
      setVisibility('hidden');
      expect(getRefetchInterval('locked', document.visibilityState === 'visible')).toBe(false);
    });

    it('resumes polling when tab becomes visible again', () => {
      setVisibility('hidden');
      expect(getRefetchInterval('locked', document.visibilityState === 'visible')).toBe(false);
      setVisibility('visible');
      expect(getRefetchInterval('locked', document.visibilityState === 'visible')).toBe(30_000);
    });

    it('does not poll terminal states even when tab is visible', () => {
      setVisibility('visible');
      for (const status of TERMINAL_STATUSES) {
        expect(getRefetchInterval(status, document.visibilityState === 'visible')).toBe(false);
      }
    });

    it('does not poll transitional states when tab is hidden', () => {
      setVisibility('hidden');
      for (const status of TRANSITIONAL_STATUSES) {
        expect(getRefetchInterval(status, document.visibilityState === 'visible')).toBe(false);
      }
    });
  });

  describe('polling lifecycle', () => {
    it('starts polling on transitional state and stops on terminal state', () => {
      // Gift starts as pending_payment -> polling active
      expect(getRefetchInterval('pending_payment', true)).toBe(30_000);

      // Cron transitions to locked -> polling continues
      expect(getRefetchInterval('locked', true)).toBe(30_000);

      // Gift is claimed -> polling stops
      expect(getRefetchInterval('claimed', true)).toBe(false);
    });

    it('stops polling when gift expires', () => {
      expect(getRefetchInterval('locked', true)).toBe(30_000);
      expect(getRefetchInterval('expired', true)).toBe(false);
    });

    it('stops polling when gift is cancelled', () => {
      expect(getRefetchInterval('pending_payment', true)).toBe(30_000);
      expect(getRefetchInterval('cancelled', true)).toBe(false);
    });
  });
});