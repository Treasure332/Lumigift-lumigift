/**
 * @jest-environment jsdom
 *
 * usePendingClaims (issue #634): fetched on init, cached for 5 minutes,
 * shared between consumers, never caches signed-out results, fails soft.
 */
import { renderHook, waitFor, act } from "@testing-library/react";
import {
  PENDING_CLAIMS_CACHE_MS,
  invalidatePendingClaims,
  loadPendingClaims,
  resetPendingClaimsCache,
  usePendingClaims,
} from "@/hooks/usePendingClaims";

const fetchMock = jest.fn();

function ok(count: number) {
  return { ok: true, status: 200, json: async () => ({ success: true, data: { count } }) };
}

beforeEach(() => {
  resetPendingClaimsCache();
  fetchMock.mockReset();
  (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe("usePendingClaims", () => {
  it("fetches the count on mount", async () => {
    fetchMock.mockResolvedValue(ok(3));
    const { result } = renderHook(() => usePendingClaims());
    expect(result.current).toBe(0);
    await waitFor(() => expect(result.current).toBe(3));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/gifts/pending-claims");
  });

  it("serves the cached value for 5 minutes without refetching", async () => {
    fetchMock.mockResolvedValue(ok(2));
    const t0 = Date.now();
    await loadPendingClaims(t0);
    await loadPendingClaims(t0 + PENDING_CLAIMS_CACHE_MS - 1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue(ok(5));
    const refreshed = await loadPendingClaims(t0 + PENDING_CLAIMS_CACHE_MS + 1_000);
    // (fetchedAt is Date.now() at fetch time, so emulate expiry via the clock arg)
    expect(refreshed).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one request between concurrent consumers", async () => {
    fetchMock.mockResolvedValue(ok(4));
    const a = renderHook(() => usePendingClaims());
    const b = renderHook(() => usePendingClaims());
    await waitFor(() => expect(a.result.current).toBe(4));
    await waitFor(() => expect(b.result.current).toBe(4));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns 0 and does not cache when signed out (401)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    expect(await loadPendingClaims()).toBe(0);
    fetchMock.mockResolvedValue(ok(1));
    expect(await loadPendingClaims()).toBe(1); // refetched: the 401 was not cached
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a network error", () => fetchMock.mockRejectedValue(new Error("offline"))],
    ["a 500 response", () => fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })],
    ["an error payload", () => fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ success: false }) })],
    ["a non-numeric count", () => fetchMock.mockResolvedValue(ok(NaN))],
  ])("degrades to 0 on %s", async (_label, arrange) => {
    arrange();
    const { result } = renderHook(() => usePendingClaims());
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(result.current).toBe(0);
  });

  it("clamps negative / fractional counts", async () => {
    fetchMock.mockResolvedValue(ok(-4));
    expect(await loadPendingClaims()).toBe(0);
    resetPendingClaimsCache();
    fetchMock.mockResolvedValue(ok(2.9));
    expect(await loadPendingClaims()).toBe(2);
  });

  it("invalidatePendingClaims refreshes mounted consumers (e.g. after sign-in)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    const { result } = renderHook(() => usePendingClaims());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(result.current).toBe(0);

    fetchMock.mockResolvedValue(ok(7));
    await act(async () => {
      await invalidatePendingClaims();
    });
    await waitFor(() => expect(result.current).toBe(7));
  });
});
