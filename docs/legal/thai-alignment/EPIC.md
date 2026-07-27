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
| Cookies | Four UI categories mapped onto existing `CONSENT_PURPOSES` (+ optional `functional` only if counsel requires) via `/privacy-center` |
| Scope | Text text + age honesty + granular cookies + tests; no deploy until counsel |

## PR sequence

| PR | Scope | Status |
| --- | --- | --- |
| **PR1** | Epic + scratchpad drafts committed · `‹‹` pre-commit gate (apps/packages) · GFM table parser | this branch |
| **PR2** | A2 vendor/region fill · A1 Privacy Notice source · A3 Terms redline (still counsel-gated) | blocked on founder/counsel fills |
| **PR3** | B rename + C i18n + 301 | after PR2 text freeze |
| **PR4** | E cookie panel on privacy-center · D age Terms/product alignment | parallelizable after schema map |
| **PR5** | G tests · counsel screenshot pack · merge + promote only after sign-off | last |

## Founder / counsel blockers (before PR2)

1. Effective date (identical in Notice + Terms)
2. DPO Option A or B (Notice §2.1)
3. Registered address matching DBD (ตำบล)
4. Dormant-balance holding period (redline C-05)
5. Policy for existing under-20 accounts (remediate vs grandfather)

## Drafts

Counsel working copies (still contain `‹‹…››` placeholders by design):

- [`drafts/privacy-notice.bilingual.md`](./drafts/privacy-notice.bilingual.md)
- [`drafts/terms-of-use.redline.md`](./drafts/terms-of-use.redline.md)

Production legal strings remain under `apps/app/src/legal/*Markdown.ts` until PR2.

## Non-goals (tracked elsewhere)

- ETDA digital platform notification
- DBD e-commerce registration display
- Entity conversion ห้างหุ้นส่วนจำกัด → บริษัทจำกัด
