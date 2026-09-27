# GoGoCash agent skills

Project-specific procedures for humans and coding agents. Canonical location:
`.claude/skills/gogocash-*/SKILL.md`. Domain truth stays in `knowledge/`;
these files are the short “when X, run Y, never Z”.

## Load

Claude Code / Cursor / Grok pick these up from this directory. Trigger is the
YAML `description`. Prefer loading **one** matching skill, not the whole set.

## Catalog

### Already there

| Skill | When |
| --- | --- |
| `gogocash-api-testing` | `apps/api` Jest — `npm test`, never bare `npx jest` |
| `gogocash-eas-release` | EAS → Play Closed Alpha |
| `gogocash-ios-build` | iOS Simulator / CocoaPods / signing |
| `gogocash-issue-style` | GitHub issue body + labels |
| `gogocash-i18n-thai` | Alias of `gogocash-i18n` (Thai trigger) |

### Daily (P0)

| Skill | When |
| --- | --- |
| `gogocash-promote` | Merge if CI green, then main → preview → production |
| `gogocash-depot-ci` | CI is Depot (`.depot/workflows`), not GitHub Actions |
| `gogocash-posthog` | Events, dashboards, no URLs/PII, Bangkok clock, founder key apply |
| `gogocash-app-web-images` | Images.yml / Trivy / preview digest pin |
| `gogocash-feature-flags` | `EXPO_PUBLIC_ENABLE_*` unset = enabled |
| `gogocash-i18n` | Customer copy — English-keyed `tc()`, overlay th+vi |

### Next (P1)

| Skill | When |
| --- | --- |
| `gogocash-app-testing` | `apps/app` Vitest (unit vs render config) |
| `gogocash-admin` | Mock mode, 24h time, FormData headers |
| `gogocash-activation` | Shop Now / Xtra / GoGoLink / GoGoTrack mint |
| `gogocash-ota-vs-native` | OTA vs EAS rebuild |
| `gogocash-identity` | Session JWT vs Firebase; LINE mini-app vs store app |

### Brand and store

| Skill | When |
| --- | --- |
| `gogocash-logo-design` | GO logo / app icon upgrade: appicons.store rules, SVG masters, `render-icons.mjs` exports + QA |
| `gogocash-store-screenshots` | App Store / Play screenshots via upstream `app-store-screenshots`, pinned clone of vetted commit 7512886 |

## Do not duplicate

Fee Structure, conversion-net, postback, PDPA, Mongo ops → `knowledge/`.
Generic Nest/React/Expo → existing ECC skills.
