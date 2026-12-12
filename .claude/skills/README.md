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
| `gogocash-promote` | Merge if CI green, then main → preview → production; the Cloudflare release order (containers, migrations, proofs) |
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
| `gogocash-admin-redesign-page` | Admin redesign v2 page pre-flight: pinned tests, cache, races, real API shapes, money cut, Bangkok time, roles, focus |
| `gogocash-admin-api-endpoint` | Admin API route: guards, country scope, who may change global settings, RBAC and route-inventory pins, read logs, live regression |
| `gogocash-money-write` | Wallet, points, reward, payout or merge write: key replay first, member lock, refusals, effect hash, cut money, real-Mongo specs of the three families, e2e included (`npm run test:mongo -w gogocash-api`) |
| `gogocash-activation` | Shop Now / Xtra / GoGoLink / GoGoTrack mint |
| `gogocash-ota-vs-native` | OTA vs EAS rebuild |
| `gogocash-identity` | Session JWT vs Firebase; LINE mini-app vs store app |
| `gogocash-verify` | Local proof artifacts on every PR (mirror of `.cursor/skills/verify-gogocash`) |
| `gogocash-preview-check` | Merged admin redesign page on preview: read-only screenshots as the Viewer test admin, personal data masked, attached to the card; refuses production |

### Founder workflows

| Skill | When |
| --- | --- |
| `gogocash-ship-pr` | `commit+pr`, `if ci pass merge it`, cleanup; every PR opens as a Draft and is marked ready only right before the merge, on a branch that contains `origin/main`; done means verify-gogocash proof attached |
| `gogocash-solve-issue` | Solve a ticket end to end, status comment, batch ticket updates; attach verify proof before ready-for-review |
| `gogocash-card-delivery` | Many Project 17 cards in parallel: live check, claim, Draft PR, fresh review, fix rounds, merge on PASS plus a green gate, close-out, recovery; bundled scripts |
| `gogocash-swarm` | Hand-run (`/gogocash-swarm`): at most 3 workers over slices of one job, or racing on one brief, at one pinned commit; read-only workers are Explore agents and each writer gets its own checkout; one report in which every result names its commit and method; opens no PR |
| `gogocash-prod-ops-handoff` | Production reads and guarded writes that the founder runs |
| `gogocash-catalog-ops` | Bulk catalog Offers and tracking links via the catalog-ops CLI |
| `gogocash-founder-decisions` | Before asking the founder or acting on his behalf: what is already decided, what is always his, how to recommend and frame a Decision Brief, how to read his short replies |
| `gogocash-design-review` | Hand-run (`/gogocash-design-review`): read-only reviewers check a Plan before its build (the full review for a Large ticket, one reviewer for a Standard one), a doc someone must act on, or a design or plan doc against the code |

## Do not duplicate

Fee Structure, conversion-net, postback, PDPA, Mongo ops → `knowledge/`.
Generic Nest/React/Expo → existing ECC skills.
