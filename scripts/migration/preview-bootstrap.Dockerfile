# Runner-local derivative of the canonical pinned loader image. Never published.
# The workflow builds the base from this same verified main checkout.
ARG LOADER_IMAGE
FROM ${LOADER_IMAGE}
WORKDIR /app
COPY scripts ./scripts
COPY .depot/workflows ./.depot/workflows
COPY apps/migration-loader ./apps/migration-loader
COPY packages/data-model ./packages/data-model
COPY packages/db ./packages/db
COPY packages/money ./packages/money
COPY docs/migration ./docs/migration
COPY package.json package-lock.json .npmrc ./
# Preserve the canonical image's runtime dependencies and non-root execution.
USER mongodb:mongodb
ENTRYPOINT ["node", "/app/scripts/migration/preview-bootstrap.mjs"]
CMD []
