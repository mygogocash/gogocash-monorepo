# TabRoute

A pre-wired tab route: one classic route that several redesigned pages share as tabs. Each tab has its own stub, and each stub returns today's page until its page ticket replaces it.

## When to use

- A classic route that holds several tabs, where each tab is its own page ticket. Today that is `/brands` (pages 31, 32, 36, 38 and 40), `/conversion` (pages 20 and 21) and `/notifications` (pages 50, 78 and 79).
- Not for a route with one redesigned page. That page switches on its own piece, as `/reward` does.

## What you provide

- `legacy: ReactNode`: today's page for the whole route, built by the server page and passed in unchanged. An unwired stub returns `legacy`.
- Page tickets replace only their own `route.tsx`. The route claims its own `?tab=` (or path) and returns `legacy` for every other URL.
- The ten pieces and their URLs:

| Piece | Tab | URL | Stub |
|---|---|---|---|
| `top-brands` | 31, Top brands (#4218) | `/brands?tab=top-brands` | `TopBrandsRoute` |
| `landing-rails` | 32, Landing rails (#4219) | `/brands?tab=landing-rails` | `LandingRailsRoute` |
| `commission` | 36, Commission (#4224) | `/brands?tab=commission` | `CommissionRoute` |
| `terms` | 38, Terms by category (#4226) | `/brands?tab=policy` | `TermsRoute` |
| `tracking-links` | 40, User tracking links (#4228) | `/brands?tab=deeplink` | `TrackingLinksRoute` |
| `conversions` | 20, Conversion lists (#4205) | `/conversion` (any `?tab=` except `created`) | `ConversionsRoute` |
| `created-conversions` | 21, Created conversions (#4206) | `/conversion?tab=created` | `CreatedConversionsRoute` |
| `campaigns` | 50, Campaigns and email (#4239) | `/notifications` with no `?tab=`, `?tab=members`, or any `?tab=` the hub does not know | `CampaignsRoute` |
| `alert-routing` | 78, Alert routing (#4270) | `/notifications?tab=ops` | `AlertRoutingRoute` |
| `transactional-emails` | 79, Transactional emails (#4271) | `/notifications?tab=catalog` | `TransactionalEmailsRoute` |

## Anatomy and sizes

- Each route's `page.tsx` starts from today's page and wraps it once per piece that is on, in switch-line order. On `/brands` the Brands switch comes last, so `BrandsRoute` stays outermost.
- Each stub is one file, `apps/admin/src/redesign/<piece>/route.tsx`, with one `legacy` prop and no styles of its own.
- The route's Suspense boundary stays in the page: `OffersManagementFallback` on `/brands`, no fallback on `/conversion` and `/notifications`.

## States

- Piece off: its switch is skipped. With every piece of a route off, the page is today's page, untouched.
- Piece on, unwired stub: the stub returns `legacy`, so the tab looks exactly as it does today.
- Piece on, page ticket landed: its component renders on its own URL, and every other URL still returns `legacy`.

## Do / Don't

- Do keep the switch line in the route's `page.tsx` when a page ticket lands. Only the stub file changes.
- Do return `legacy` for every URL the tab does not claim, including any legacy redirect the route runs.
- Don't await `searchParams` in the server page. Tab detection belongs to the client route (see `apps/admin/src/lib/nextAppPageProps.ts`).

## Source

- `apps/admin/src/app/(admin)/(others-pages)/brands/page.tsx`, `conversion/page.tsx` and `notifications/page.tsx`: the three shared routes and their switch lines.
- `apps/admin/src/redesign/<piece>/route.tsx`: the ten stubs, with their pinning tests in `route.test.tsx` next to each.
- `apps/admin/src/config/adminDesignMix.ts`: the piece list.
