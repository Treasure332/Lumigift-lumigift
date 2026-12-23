export interface CloudinaryUploadResult {
  url: string;
  publicId: string;
}

/** The only hosts we will fetch media from (Cloudinary CDN). */
const ALLOWED_MEDIA_HOSTS = new Set(["res.cloudinary.com"]);

/** Returns true when an IPv4 or IPv6 literal falls in a private/loopback/link-local range. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  if (host.includes(":")) {
    // IPv4-mapped IPv6 (::ffff:10.0.0.1) — check the embedded IPv4 address.
    const mapped = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateHost(mapped[1]);
    return (
      host === "::" ||
      host === "::1" ||
      /^f[cd][0-9a-f]{2}:/.test(host) || // fc00::/7 unique local
      /^fe[89ab][0-9a-f]:/.test(host) // fe80::/10 link-local
    );
  }

  return false;
}

/**
 * Validates a URL before the server fetches it. Only HTTPS URLs on the
 * Cloudinary CDN host allowlist are accepted, and private/loopback/link-local
 * addresses are always rejected.
 *
 * @throws If the URL is malformed, not HTTPS, has credentials, targets a host
 *   outside the allowlist, or targets a private IP address.
 * @returns The parsed `URL` for the caller to fetch.
 */
export function assertAllowedMediaUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid media URL");
  }

  if (url.protocol !== "https:") {
    throw new Error("Media URL must use HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("Media URL must not contain credentials");
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error("Media URL must not target a private address");
  }
  if (!ALLOWED_MEDIA_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Media URL host is not allowed");
  }

  return url;
}

/**
 * Uploads a file to Cloudinary via the server-side `/api/uploads` route.
 *
 * File validation (size limit and MIME type allowlist) is enforced on the
 * server before the upload reaches Cloudinary, so the Cloudinary API secret
 * never leaves the server.
 *
 * @param file - The `File` object selected by the user.
 * @param fetchFn - Optional fetch function (use `csrfFetch` from `useCsrf` hook
 *   to automatically attach the CSRF token). Defaults to the global `fetch`.
 * @returns An object containing the public CDN `url` and the Cloudinary `publicId`.
 * @throws If the server returns a non-OK response or the response body contains
 *   `success: false`.
 */
export async function uploadGiftMedia(
  file: File,
  fetchFn: typeof fetch = fetch
): Promise<CloudinaryUploadResult> {
  const form = new FormData();
  form.append("file", file);

  const res = await fetchFn("/api/uploads", { method: "POST", body: form });
  const body = await res.json();

  if (!res.ok || !body.success) {
    throw new Error(body.error ?? "Upload failed");
  }

  return body.data as CloudinaryUploadResult;
}
