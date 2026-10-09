# Depot Bake targets for GoGoCash Railway images.
# - group "cache-warm" / "default": PR + local layer warming (Depot Registry only)
# - group "preview": immutable backend + preview-frontend candidates
# - group "production": immutable production-frontend candidates only
# Floating lane tags are applied by images.yml *after* scanning exact digests.
# Built by .depot/workflows/docker-cache.yml (warm) and images.yml (publish).
# The migration targets (migration-loader, ops-run, sync-bridge,
# migration-compare) are in no group and carry no GHCR tag, only their Depot
# Registry tag:
# migration-image-publish.yml, on a founder dispatch from main, replaces that
# tag with the GHCR repository, pushes by digest only and tags the digest
# after its Trivy scan.

variable "COMMIT_SHA" {
  default = "depot-cache-warm"
}

variable "GHCR_PREFIX" {
  default = "ghcr.io/mygogocash"
}

variable "POSTHOG_SOURCEMAP_CACHE_BUST" {
  default = "cache-warm"
}

variable "EXPO_PUBLIC_LIFF_ID" { default = "" }
variable "EXPO_PUBLIC_FIREBASE_API_KEY" { default = "" }
variable "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN" { default = "" }
variable "EXPO_PUBLIC_FIREBASE_PROJECT_ID" { default = "" }
variable "EXPO_PUBLIC_FIREBASE_APP_ID" { default = "" }
variable "EXPO_PUBLIC_POSTHOG_KEY" { default = "" }
variable "EXPO_PUBLIC_GA4_MEASUREMENT_ID" { default = "" }
variable "EXPO_PUBLIC_REVENUECAT_WEB_API_KEY" { default = "" }
variable "EXPO_PUBLIC_TELEGRAM_BOT_USERNAME" { default = "" }
variable "EXPO_PUBLIC_TELEGRAM_BOT_ID" { default = "" }

group "default" {
  targets = ["api", "admin", "app-web", "backup"]
}

group "cache-warm" {
  targets = ["api", "admin", "app-web", "backup"]
}

group "preview" {
  targets = ["api-preview", "admin-preview", "app-web-preview", "backup-preview"]
}

group "production" {
  # API + backup are build-time environment-neutral. Production reuses the
  # preview-built candidate-${COMMIT_SHA} digest and fails closed if it is
  # absent. Admin + Expo web inline public env values, so they must remain
  # environment-specific candidates.
  targets = ["api-production", "admin-production", "app-web-production"]
}

# --- cache-warm (Depot Registry bare tags; no GHCR push required) ---

target "api" {
  context    = "."
  dockerfile = "apps/api/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-api-depot"]
}

target "admin" {
  context    = "."
  dockerfile = "apps/admin/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-admin-depot"]
  args = {
    NEXT_PUBLIC_API_URL             = "https://api-preview.gogocash.co"
    NEXT_PUBLIC_APP_URL             = "https://preview.gogocash.co"
    NEXT_PUBLIC_ENABLE_CREDIT_SCORE = "false"
    NEXT_PUBLIC_ENABLE_GOGOPASS     = "true"
    RAILWAY_GIT_COMMIT_SHA          = "${COMMIT_SHA}"
  }
}

target "app-web" {
  context    = "."
  # Depot/BuildKit Dockerfile (PostHog secret mounts). Railway uses
  # Dockerfile.web.railway — classic docker build rejects RUN --mount.
  dockerfile = "apps/app/Dockerfile.web.depot"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-app-web-depot"]
  args = {
    # Not free-form placeholders: Dockerfile.web.depot sets
    # EXPO_PUBLIC_WEB_BUILD_HOSTED=1, which arms webExportEnvGuard.mjs. The
    # guard demands ACCOUNT_DATA_SOURCE="backend" (anything else would ship a
    # fixtures-wired bundle) and pairs preview.gogocash.co with the preview API
    # and APP_ENV "staging". Drift here fails the bake at `npm run export:web`.
    EXPO_PUBLIC_API_URL                   = "https://api-preview.gogocash.co"
    EXPO_PUBLIC_APP_ENV                   = "staging"
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE       = "backend"
    EXPO_PUBLIC_FRONTEND_URL              = "https://preview.gogocash.co"
    EXPO_PUBLIC_LIFF_ID                   = "${EXPO_PUBLIC_LIFF_ID}"
    EXPO_PUBLIC_FIREBASE_API_KEY          = "${EXPO_PUBLIC_FIREBASE_API_KEY}"
    # Cache warming has no deploy-lane environment. Use the public Firebase
    # helper host so the Nginx layer can build; preview and production targets
    # replace this with their explicitly supplied lane value below.
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN      = "gogocash-7518f.firebaseapp.com"
    EXPO_PUBLIC_FIREBASE_PROJECT_ID       = "${EXPO_PUBLIC_FIREBASE_PROJECT_ID}"
    EXPO_PUBLIC_FIREBASE_APP_ID           = "${EXPO_PUBLIC_FIREBASE_APP_ID}"
    EXPO_PUBLIC_POSTHOG_KEY               = "${EXPO_PUBLIC_POSTHOG_KEY}"
    EXPO_PUBLIC_POSTHOG_HOST              = "https://us.i.posthog.com"
    EXPO_PUBLIC_GA4_MEASUREMENT_ID        = "${EXPO_PUBLIC_GA4_MEASUREMENT_ID}"
    EXPO_PUBLIC_EAS_PROJECT_ID            = "0039c25f-f88e-491d-8da9-85b8d6e66558"
    EXPO_PUBLIC_ENABLE_GOGOPASS           = "0"
    EXPO_PUBLIC_ENABLE_REWARDED_ADS       = "0"
    EXPO_PUBLIC_REVENUECAT_WEB_API_KEY    = "${EXPO_PUBLIC_REVENUECAT_WEB_API_KEY}"
    EXPO_PUBLIC_ENABLE_GOTOTRACK          = "1"
    EXPO_PUBLIC_ENABLE_GOLINK             = "1"
    EXPO_PUBLIC_GOLINK_COMING_SOON        = "0"
    EXPO_PUBLIC_ENABLE_CREDIT_SCORE       = "0"
    EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS = "0"
    EXPO_PUBLIC_ENABLE_SPEND              = "1"
    EXPO_PUBLIC_ENABLE_COMPARE            = "1"
    EXPO_PUBLIC_ENABLE_WEBMCP             = "0"
    EXPO_PUBLIC_ENABLE_DAILY_CHECKIN      = "0"
    EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER = "0"
    EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED  = "0"
    EXPO_PUBLIC_ENABLE_FLASH_SALE         = "0"
    EXPO_PUBLIC_ENABLE_FLOATING_WIDGET    = "0"
    EXPO_PUBLIC_ENABLE_CHAT_HUB           = "0"
    EXPO_PUBLIC_ENABLE_SUPPORT_CHAT       = "0"
    EXPO_PUBLIC_DESIGN_MIX                = ""
    EXPO_PUBLIC_TELEGRAM_BOT_USERNAME     = "${EXPO_PUBLIC_TELEGRAM_BOT_USERNAME}"
    EXPO_PUBLIC_TELEGRAM_BOT_ID           = "${EXPO_PUBLIC_TELEGRAM_BOT_ID}"
    POSTHOG_SOURCEMAP_CACHE_BUST          = "${POSTHOG_SOURCEMAP_CACHE_BUST}"
    RAILWAY_GIT_COMMIT_SHA                = "${COMMIT_SHA}"
  }
}

target "backup" {
  # Context is the monorepo root, not scripts/backup — the Dockerfile's COPY is
  # root-relative (`COPY scripts/backup/mongo-r2-backup.sh`) because Railway
  # builds it that way (scripts/backup/railway.json → dockerfilePath from root).
  # A narrower context both breaks the COPY and warms layers Railway never hits.
  context    = "."
  dockerfile = "scripts/backup/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-mongo-backup-depot"]
}

# --- migration-loader (#3022): a static contract, in no group ---
# Only an explicit `depot bake migration-loader` builds it, into the Depot
# Registry tag below; it has no GHCR tag and is never published or deployed
# from here. migration-image-publish.yml publishes it by digest on a founder
# dispatch. scripts/migration/test/loader-image.test.mjs pins this block.

target "migration-loader" {
  context    = "."
  dockerfile = "apps/migration-loader/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-migration-loader-depot"]
}

# --- migration-loader-spike (#3019): a static contract, in no group ---
# The raw-zone spike image: a separate target, so the rehearsal image above
# keeps its install closure. Only an explicit `depot bake
# migration-loader-spike` builds it, into the Depot Registry tag below; it has
# no GHCR tag and is never published or deployed from here.
# apps/migration-loader/test/spike-raw-zone.test.ts pins this block.

target "migration-loader-spike" {
  context    = "."
  dockerfile = "apps/migration-loader/spike/raw-zone/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-migration-loader-spike-depot"]
}

# --- ops-run (#3042 S9): a static contract, in no group ---
# Only an explicit `COMMIT_SHA=<40-hex commit> depot bake ops-run` builds it,
# into the Depot Registry tag below; it has no GHCR tag and is never published
# or deployed from here (migration-image-publish.yml publishes it by digest on
# a founder dispatch). The Dockerfile refuses an OPS_RUN_IMAGE_SHA that is
# not 40 hex, so the default COMMIT_SHA fails the build.
# scripts/ci-workflows.test.mjs pins this block.

target "ops-run" {
  context    = "."
  dockerfile = "apps/ops-run/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-ops-run-depot"]
  args = {
    OPS_RUN_IMAGE_SHA = "${COMMIT_SHA}"
  }
}

# --- sync-bridge (#3020): a static contract, in no group ---
# Only an explicit `depot bake sync-bridge` builds it, into the Depot Registry
# tag below; it has no GHCR tag and is never published or deployed from here.
# Publishing a digest-pinned image is a deploy step under #3012: the founder
# dispatches migration-image-publish.yml.
# scripts/ci-workflows.test.mjs pins this block.

target "sync-bridge" {
  context    = "."
  dockerfile = "apps/sync-bridge/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-sync-bridge-depot"]
}

# --- migration-compare (#3017 K8): a static contract, in no group ---
# Only an explicit `depot bake migration-compare` builds it, into the Depot
# Registry tag below; it has no GHCR tag and is never published or deployed
# from here. migration-image-publish.yml publishes it by digest on a founder
# dispatch; the Railway service is a founder deploy step (G7, G2).
# scripts/ci-workflows.test.mjs pins this block.

target "migration-compare" {
  context    = "."
  dockerfile = "apps/migration-compare/Dockerfile"
  platforms  = ["linux/amd64"]
  tags       = ["gogocash-migration-compare-depot"]
}

# --- preview deploy (GHCR) ---

target "api-preview" {
  inherits = ["api"]
  tags = [
    "${GHCR_PREFIX}/gogocash-api:candidate-${COMMIT_SHA}",
  ]
}

target "admin-preview" {
  inherits = ["admin"]
  tags = [
    "${GHCR_PREFIX}/gogocash-admin:candidate-preview-${COMMIT_SHA}",
  ]
  args = {
    NEXT_PUBLIC_API_URL             = "https://api-preview.gogocash.co"
    NEXT_PUBLIC_APP_URL             = "https://preview.gogocash.co"
    NEXT_PUBLIC_ENABLE_CREDIT_SCORE = "false"
    NEXT_PUBLIC_ENABLE_GOGOPASS     = "true"
    RAILWAY_GIT_COMMIT_SHA          = "${COMMIT_SHA}"
  }
}

target "app-web-preview" {
  inherits = ["app-web"]
  secret = [
    {
      type = "env"
      id   = "POSTHOG_CLI_API_KEY"
    },
    {
      type = "env"
      id   = "POSTHOG_CLI_PROJECT_ID"
    },
    {
      type = "env"
      id   = "POSTHOG_CLI_HOST"
    },
  ]
  tags = [
    "${GHCR_PREFIX}/gogocash-app-web:candidate-preview-${COMMIT_SHA}",
  ]
  args = {
    # These four are guard-checked — see the note on target "app-web". This
    # block overrides the inherited args wholesale, so the values must be
    # restated correctly here; they are not picked up from the parent.
    EXPO_PUBLIC_API_URL                   = "https://api-preview.gogocash.co"
    EXPO_PUBLIC_APP_ENV                   = "staging"
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE       = "backend"
    EXPO_PUBLIC_FRONTEND_URL              = "https://preview.gogocash.co"
    EXPO_PUBLIC_LIFF_ID                   = "${EXPO_PUBLIC_LIFF_ID}"
    EXPO_PUBLIC_FIREBASE_API_KEY          = "${EXPO_PUBLIC_FIREBASE_API_KEY}"
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN      = "${EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN}"
    EXPO_PUBLIC_FIREBASE_PROJECT_ID       = "${EXPO_PUBLIC_FIREBASE_PROJECT_ID}"
    EXPO_PUBLIC_FIREBASE_APP_ID           = "${EXPO_PUBLIC_FIREBASE_APP_ID}"
    EXPO_PUBLIC_POSTHOG_KEY               = "${EXPO_PUBLIC_POSTHOG_KEY}"
    EXPO_PUBLIC_POSTHOG_HOST              = "https://us.i.posthog.com"
    EXPO_PUBLIC_GA4_MEASUREMENT_ID        = "${EXPO_PUBLIC_GA4_MEASUREMENT_ID}"
    EXPO_PUBLIC_EAS_PROJECT_ID            = "0039c25f-f88e-491d-8da9-85b8d6e66558"
    EXPO_PUBLIC_ENABLE_GOGOPASS           = "0"
    EXPO_PUBLIC_ENABLE_REWARDED_ADS       = "0"
    EXPO_PUBLIC_REVENUECAT_WEB_API_KEY    = "${EXPO_PUBLIC_REVENUECAT_WEB_API_KEY}"
    EXPO_PUBLIC_ENABLE_GOTOTRACK          = "1"
    EXPO_PUBLIC_ENABLE_GOLINK             = "1"
    EXPO_PUBLIC_GOLINK_COMING_SOON        = "0"
    EXPO_PUBLIC_ENABLE_CREDIT_SCORE       = "0"
    EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS = "0"
    EXPO_PUBLIC_ENABLE_SPEND              = "1"
    EXPO_PUBLIC_ENABLE_COMPARE            = "1"
    EXPO_PUBLIC_ENABLE_WEBMCP             = "1"
    # v2 Home engagement + in-app chat: on for the preview web only (owner,
    # 2026-09-28). The API kill switches on gogocash-api-preview are the
    # runtime brakes; production and cache-warm targets pin these to "0".
    EXPO_PUBLIC_ENABLE_DAILY_CHECKIN      = "1"
    EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER = "0"
    EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED  = "1"
    EXPO_PUBLIC_ENABLE_FLASH_SALE         = "1"
    EXPO_PUBLIC_ENABLE_FLOATING_WIDGET    = "1"
    EXPO_PUBLIC_ENABLE_CHAT_HUB           = "1"
    EXPO_PUBLIC_ENABLE_SUPPORT_CHAT       = "1"
    EXPO_PUBLIC_DESIGN_MIX                = ""
    EXPO_PUBLIC_TELEGRAM_BOT_USERNAME     = "${EXPO_PUBLIC_TELEGRAM_BOT_USERNAME}"
    EXPO_PUBLIC_TELEGRAM_BOT_ID           = "${EXPO_PUBLIC_TELEGRAM_BOT_ID}"
    POSTHOG_SOURCEMAP_CACHE_BUST          = "${POSTHOG_SOURCEMAP_CACHE_BUST}"
    REQUIRE_POSTHOG_SOURCEMAPS            = "1"
    RAILWAY_GIT_COMMIT_SHA                = "${COMMIT_SHA}"
  }
}

target "backup-preview" {
  inherits = ["backup"]
  tags = [
    "${GHCR_PREFIX}/gogocash-mongo-backup:candidate-${COMMIT_SHA}",
  ]
}

# --- production deploy (GHCR) ---

target "api-production" {
  inherits = ["api"]
  tags = [
    "${GHCR_PREFIX}/gogocash-api:candidate-${COMMIT_SHA}",
  ]
}

target "admin-production" {
  inherits = ["admin"]
  tags = [
    "${GHCR_PREFIX}/gogocash-admin:candidate-production-${COMMIT_SHA}",
  ]
  args = {
    NEXT_PUBLIC_API_URL             = "https://api.gogocash.co"
    NEXT_PUBLIC_APP_URL             = "https://app.gogocash.co"
    NEXT_PUBLIC_ENABLE_CREDIT_SCORE = "false"
    NEXT_PUBLIC_ENABLE_GOGOPASS     = "true"
    RAILWAY_GIT_COMMIT_SHA          = "${COMMIT_SHA}"
  }
}

target "app-web-production" {
  inherits = ["app-web"]
  secret = [
    {
      type = "env"
      id   = "POSTHOG_CLI_API_KEY"
    },
    {
      type = "env"
      id   = "POSTHOG_CLI_PROJECT_ID"
    },
    {
      type = "env"
      id   = "POSTHOG_CLI_HOST"
    },
  ]
  tags = [
    "${GHCR_PREFIX}/gogocash-app-web:candidate-production-${COMMIT_SHA}",
  ]
  args = {
    # Guard-checked — see the note on target "app-web". app.gogocash.co pairs
    # with api.gogocash.co and APP_ENV "production"; ACCOUNT_DATA_SOURCE must
    # still be "backend" or this image ships fixtures to real users.
    EXPO_PUBLIC_API_URL                   = "https://api.gogocash.co"
    EXPO_PUBLIC_APP_ENV                   = "production"
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE       = "backend"
    EXPO_PUBLIC_FRONTEND_URL              = "https://app.gogocash.co"
    EXPO_PUBLIC_LIFF_ID                   = "${EXPO_PUBLIC_LIFF_ID}"
    EXPO_PUBLIC_FIREBASE_API_KEY          = "${EXPO_PUBLIC_FIREBASE_API_KEY}"
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN      = "${EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN}"
    EXPO_PUBLIC_FIREBASE_PROJECT_ID       = "${EXPO_PUBLIC_FIREBASE_PROJECT_ID}"
    EXPO_PUBLIC_FIREBASE_APP_ID           = "${EXPO_PUBLIC_FIREBASE_APP_ID}"
    EXPO_PUBLIC_POSTHOG_KEY               = "${EXPO_PUBLIC_POSTHOG_KEY}"
    EXPO_PUBLIC_POSTHOG_HOST              = "https://us.i.posthog.com"
    EXPO_PUBLIC_GA4_MEASUREMENT_ID        = "${EXPO_PUBLIC_GA4_MEASUREMENT_ID}"
    EXPO_PUBLIC_EAS_PROJECT_ID            = "0039c25f-f88e-491d-8da9-85b8d6e66558"
    EXPO_PUBLIC_ENABLE_GOGOPASS           = "0"
    EXPO_PUBLIC_ENABLE_REWARDED_ADS       = "0"
    EXPO_PUBLIC_REVENUECAT_WEB_API_KEY    = "${EXPO_PUBLIC_REVENUECAT_WEB_API_KEY}"
    EXPO_PUBLIC_ENABLE_GOTOTRACK          = "1"
    EXPO_PUBLIC_ENABLE_GOLINK             = "1"
    EXPO_PUBLIC_GOLINK_COMING_SOON        = "0"
    EXPO_PUBLIC_ENABLE_CREDIT_SCORE       = "0"
    EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS = "0"
    EXPO_PUBLIC_ENABLE_SPEND              = "1"
    EXPO_PUBLIC_ENABLE_COMPARE            = "1"
    EXPO_PUBLIC_ENABLE_WEBMCP             = "0"
    EXPO_PUBLIC_ENABLE_DAILY_CHECKIN      = "0"
    EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER = "0"
    EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED  = "0"
    EXPO_PUBLIC_ENABLE_FLASH_SALE         = "0"
    EXPO_PUBLIC_ENABLE_FLOATING_WIDGET    = "0"
    EXPO_PUBLIC_ENABLE_CHAT_HUB           = "0"
    EXPO_PUBLIC_ENABLE_SUPPORT_CHAT       = "0"
    EXPO_PUBLIC_DESIGN_MIX                = ""
    EXPO_PUBLIC_TELEGRAM_BOT_USERNAME     = "${EXPO_PUBLIC_TELEGRAM_BOT_USERNAME}"
    EXPO_PUBLIC_TELEGRAM_BOT_ID           = "${EXPO_PUBLIC_TELEGRAM_BOT_ID}"
    POSTHOG_SOURCEMAP_CACHE_BUST          = "${POSTHOG_SOURCEMAP_CACHE_BUST}"
    REQUIRE_POSTHOG_SOURCEMAPS            = "1"
    RAILWAY_GIT_COMMIT_SHA                = "${COMMIT_SHA}"
  }
}
