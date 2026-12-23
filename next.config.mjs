import { withSentryConfig } from "@sentry/nextjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  // Moved out of experimental in Next.js 15+
  serverExternalPackages: ["@stellar/stellar-sdk"],
  experimental: {
    // Cap Server Action body payloads to 1 MB (default is 1 MB; set
    // explicitly so the limit is visible and documented).
    serverActions: {
      bodySizeLimit: "1mb",
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
        pathname: "/**",
      },
    ],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 604800,
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },
  // Nonce-based CSP is set dynamically in src/proxy.ts.
  // Static security headers are added here as defaults.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options",           value: "DENY" },
          { key: "X-Content-Type-Options",     value: "nosniff" },
          { key: "X-XSS-Protection",            value: "0" },
          { key: "Referrer-Policy",            value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy",         value: "camera=(), microphone=(), geolocation=()" },
          // HSTS with preload: max-age=63072000 (2 years) is required by hstspreload.org.
          // Before submitting to the preload list, verify this header is returned in staging
          // by checking https://hstspreload.org and https://securityheaders.com for an A+ rating.
          // Submission: https://hstspreload.org/?domain=<your-domain>
          { key: "Strict-Transport-Security",  value: "max-age=63072000; includeSubDomains; preload" },
        ],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  silent: true,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
});
