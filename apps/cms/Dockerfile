# syntax=docker/dockerfile:1
#
# GoGoCash Learn CMS (Payload 3 / Next.js standalone).
# BUILD CONTEXT = monorepo ROOT:
#   docker build -f apps/cms/Dockerfile -t gogocash-cms .

FROM node:26-slim AS builder
WORKDIR /app

COPY package.json package-lock.json .npmrc ./
COPY apps/cms/package.json ./apps/cms/package.json
COPY packages/brand-shell/package.json ./packages/brand-shell/package.json

RUN npm install --global npm@10.9.8 \
 && npm ci \
      --workspace @gogocash/cms \
      --include-workspace-root=false \
      --legacy-peer-deps \
      --include=dev \
      --ignore-scripts \
 && npm rebuild sharp \
 && npm audit --workspace @gogocash/cms --omit=dev --audit-level=moderate

COPY apps/cms ./apps/cms
COPY packages/brand-shell ./packages/brand-shell

ARG PAYLOAD_PUBLIC_SERVER_URL
ENV PAYLOAD_PUBLIC_SERVER_URL=$PAYLOAD_PUBLIC_SERVER_URL

# next.config.ts evaluates the security headers at build time and Next bakes
# them into routes-manifest.json, so these three cannot be supplied at runtime:
# without them the image ships hosted=false — no HSTS, and localhost in the CSP.
ARG GOGOCASH_ENV
ENV GOGOCASH_ENV=$GOGOCASH_ENV
ARG GOGOCASH_API_URL
ENV GOGOCASH_API_URL=$GOGOCASH_API_URL
ARG GOGOCASH_CUSTOMER_ORIGIN
ENV GOGOCASH_CUSTOMER_ORIGIN=$GOGOCASH_CUSTOMER_ORIGIN

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# These values only satisfy Payload's build-time config validation. They are not
# baked into the runner image; Railway supplies the real runtime values.
WORKDIR /app/apps/cms
RUN NODE_OPTIONS="--no-deprecation --max-old-space-size=768" \
    ./node_modules/.bin/tsc --noEmit

RUN NODE_OPTIONS="--no-deprecation --max-old-space-size=1024" \
    CMS_DOCKER_SKIP_DUPLICATE_TYPECHECK=1 \
    PAYLOAD_SECRET=build-time-placeholder-not-for-production \
    DATABASE_URI=mongodb://127.0.0.1:27017/gogocash-learn-build \
    ../../node_modules/.bin/next build

FROM node:26-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=8080

RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/cms/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/cms/.next/static ./apps/cms/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/cms/public ./apps/cms/public

USER nextjs
EXPOSE 8080
CMD ["node", "apps/cms/server.js"]
