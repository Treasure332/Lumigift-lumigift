# ─── Global Arguments ────────────────────────────────────────────────────────
# Base image is pinned to an immutable digest so every build stage uses the
# exact same image. When bumping Node, update BOTH the tag and the digest
# deliberately (e.g. `docker buildx imagetools inspect node:<tag>` to obtain
# the new sha256 digest) — never rely on a floating tag.
ARG NODE_VERSION=20.18.3-alpine3.21@sha256:1a526b97cace6b4006256570efa1a29cd32e7784c6317195d508923822889abe

# ─── Stage 1: Dependencies ────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS deps

WORKDIR /app

# Copy package files for deterministic dependency installation
COPY package.json package-lock.json ./

# Install dependencies (clean npm cache to minimize layer size)
RUN npm ci && \
    npm cache clean --force

# ─── Stage 2: Builder ─────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS builder

WORKDIR /app

# Reuse node_modules from deps stage to speed up build
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Set build-time environment variables
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production

# Build the Next.js standalone application
RUN npm run build

# ─── Stage 3: Runner (Hardened Runtime) ─────────────────────────────────────────
FROM node:${NODE_VERSION} AS runner

# OCI Image Security & Metadata Labels
LABEL org.opencontainers.image.title="Lumigift Application" \
      org.opencontainers.image.description="Hardened production container for Lumigift" \
      org.opencontainers.image.vendor="Lumigift" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/joekeyz8/Lumigift-lumigift"

WORKDIR /app

# Set runtime environment
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME="0.0.0.0" \
    PORT=3000

# Install dumb-init for proper signal handling (SIGTERM/SIGINT) and zombie process reaping
# Pin exact version (DL3008) and clean apk cache to minimize attack surface.
# The base image ships a `node` user/group on UID/GID 1000, so remove it first and
# give that ID to the dedicated `lumigift` account. npm/npx/corepack/yarn are build
# tooling the runtime never invokes (`node server.js` only), so strip them to shrink
# the CVE surface. App directories are pre-created here so ownership is correct
# before the COPY instructions below.
RUN apk add --no-cache "dumb-init=1.2.5-r3" && \
    rm -rf /var/cache/apk/* /tmp/* && \
    deluser node && \
    delgroup node && \
    addgroup --system --gid 1000 lumigift && \
    adduser --system --uid 1000 -G lumigift lumigift && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn* && \
    mkdir -p /app/.next/cache /app/public /app/migrations && \
    chown -R lumigift:lumigift /app

# Copy only minimal standalone artifacts with non-root ownership (prevents extra chown layer)
COPY --from=builder --chown=lumigift:lumigift /app/public ./public
COPY --from=builder --chown=lumigift:lumigift /app/.next/standalone ./
COPY --from=builder --chown=lumigift:lumigift /app/.next/static ./.next/static
COPY --from=builder --chown=lumigift:lumigift /app/migrations ./migrations

# Switch to unprivileged non-root user (UID 1000)
USER lumigift:lumigift

# Expose application port
EXPOSE 3000

# Container Health Check (uses Node.js built-in HTTP client - no curl/wget needed)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

# Use dumb-init as init system for signal forwarding and PID 1 management
ENTRYPOINT ["dumb-init", "--"]

# Start Next.js standalone server
CMD ["node", "server.js"]

