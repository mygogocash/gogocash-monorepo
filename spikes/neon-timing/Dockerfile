# Neon move, Stage 0, S0.2b (#6340): the timing tool, run once in a temporary
# Railway preview service. Same pinned base image as apps/api/Dockerfile.
FROM node:26.5.1-alpine@sha256:233761595746769ebfdb6090f44fc7cdf818ae0ce62d2b37e0367723b9823e36
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY timing.mjs ./
USER node
# Run once, then idle: the service is deleted right after the run, and a
# restart must not run the timing a second time.
CMD ["sh", "-c", "node --no-warnings timing.mjs; echo \"timing-exit=$?\"; sleep 86400"]
