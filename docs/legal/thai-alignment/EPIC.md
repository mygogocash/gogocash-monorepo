# Thai legal alignment — epic

Counsel-gated program. **Do not merge to `main` or promote until Thai counsel
signs off on rendered pages.** Drafts may land in a PR; production deploy is a
separate founder go.

## Decisions locked

| Decision | Choice |
| --- | --- |
| Naming | Rename to `/privacy-notice` (301 from `/privacy-policy`) |
| Entity | Limited Partnership `0323568000161` everywhere (Privacy was wrong) |
| Parser | **Extend shared `legalMarkdown` with GFM tables** — do not flatten Notice tables |
| Age | Align Terms to 20; reuse `/age-verification` + server checks — do not invent a second gate |
| Cookies | Existing optional toggles on `/privacy-center`; banner “Cookie settings” opens that page (no silent decline); “Reject non-essential” keeps former decline semantics |
| Scope | Text text + age honesty + cookie UX + tests; no deploy until counsel |

## PR sequence

| PR | Scope | Status |
| --- | --- | --- |
| **PR1** | Epic + scratchpad drafts · placeholder gate · GFM tables | landed / stacked |
| **PR2** | A1–A3 text · B rename · C i18n · D age · E cookies · G tests | `cursor/thai-legal-complete` — counsel review before promote |

## Provisional fills (counsel must confirm before promote)

| Item | Provisional value in product copy |
| --- | --- |
| Effective date (Notice + Terms) | **1 August 2026** / **1 สิงหาคม 2569** |
| DPO | **Option A** (appointed) |
| Cookie settings URL | `/privacy-center` |
| Dormant-balance hold | **5 years** (align with counsel on limitation period) |
| Registered address | `536/3 Sangkha, Surin 32150` — **ตำบล still missing** |
| Under-20 remediation | **Not decided** — product gate is ≥20 going forward only |
| Regions / processors | Railway Mongo Singapore; PostHog US; filled vendor table in Notice |

## Drafts

Counsel working copies (may still contain `‹‹…››` placeholders by design):

- [`drafts/privacy-notice.bilingual.md`](./drafts/privacy-notice.bilingual.md)
- [`drafts/privacy-notice.filled.md`](./drafts/privacy-notice.filled.md)
- [`drafts/terms-of-use.redline.md`](./drafts/terms-of-use.redline.md)

Production legal strings live under `apps/app/src/legal/*Markdown.ts` (must stay
free of `‹‹`).

## Non-goals (tracked elsewhere)

- ETDA digital platform notification
- DBD e-commerce registration display
- Entity conversion ห้างหุ้นส่วนจำกัด → บริษัทจำกัด
