# GoGoCash Admin — runbook

## Environment

| Variable                      | Purpose                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NEXTAUTH_SECRET`             | JWT/session encryption (required for auth).                                                                                                                                                            |
| `NEXTAUTH_URL`                | Canonical app URL for NextAuth callbacks.                                                                                                                                                              |
| `NEXT_PUBLIC_IMAGE_OPT_HOSTS` | Optional comma-separated hostnames (no `https://`) added to `next.config` image `remotePatterns` and to client-side allow-list for optimized `next/image`. Example: `cdn.example.com,api.example.com`. |
| `BUILD_FOR_FIREBASE`          | Set to `1` for static export build.                                                                                                                                                                    |
| `STANDALONE`                  | Set to `1` for Docker/Node standalone output.                                                                                                                                                          |
| `ANALYZE`                     | Set to `true` when running `npm run analyze` (bundle report).                                                                                                                                          |

Copy from `.env.example` and adjust for each environment.

## Scripts

- `npm run setup:local` — create `.env.local` from `.env.example` with a generated `NEXTAUTH_SECRET` (no-op if `.env.local` exists).
- `npm run dev` — local dev server.
- `npm run build` / `npm start` — production build and serve.
- `npm run lint`: admin's guard scripts, then oxlint with `.oxlintrc.json`. CI runs `npm run lint:ci`, which also checks formatting and fails on warnings.
- `npm run analyze` — production build with `@next/bundle-analyzer` (opens browser report).

## Performance work completed (summary)

- React Query defaults tuned in `src/lib/query/queryClient.ts`.
- Stable `queryKey`s; quest offers list uses `["quest-offers"]` only (not modal state).
- MUI `DataGrid` lazy-loaded on heavy offer/withdraw detail routes.
- `QuestTable` code-split on the quest page.
- Images use `RemoteOrBlobImage` + `src/config/imageHosts.ts` for allow-listed optimization.

## Release QA checklist (manual)

1. Sign in and open **Dashboard**.
2. **Brands** (offers list) — list loads (compact filter bar, left to right: search, country filter, **Market**, **Review status**, flat/grouped view); **Market** and **Review status** are URL-driven (`?market=`, `?status=`) so an ops-alert deep link such as `/brands?status=pending_review` lands pre-filtered and survives a refresh, while search and the country filter are page-local; inline editor opens under the app layout with image previews; row actions.
3. **Brand detail** (offer detail) — coupon grid loads.
4. **Withdraw** — list and **withdraw detail** (tabs: User Info, Benefits & Scoring, Conversions, Finance, Login Tracking, Delete user data).
   - **Conversions tab** — Cashback Wallet summary; **Adjust Wallet** panel (freeze/unfreeze + add extra cashback files a pending request, no immediate credit); **Cashback approval needed** notice — inline Approve / Reject (approve credits the wallet, reject takes an optional reason and credits nothing); **All Conversions** grid with **GGC Earning** / **User Earning** columns and per-page size dropdown.
5. **Quest** — list loads with the Brands-style table (search box, status filter, row numbers, paging; the **Campaign** column shows the stored quest name, or the same `GGQ <month> <year>` suggestion as the editor, or _Unnamed_ when there is no start month); the create flow walks the three steps **General → Rewards → Tasks** (set `NEXT_PUBLIC_QUEST_STEPPER_ENABLED=false` to fall back to the old single-page editor); reward distribution switch off = auto-pay N days after the quest ends (default 7), on = operator pays manually on **Create Reward**; task order changes by dragging the handle (there is no keyboard path); task logo preview (file + offer); launch review modal before committing.
6. **Category / Banner** — tables and form image previews.
7. Toggle **light/dark** theme — no long flash on hard refresh.
8. If using real image URLs: confirm they load and add hosts to `NEXT_PUBLIC_IMAGE_OPT_HOSTS` if optimization is desired (`storage.googleapis.com` for GCS banners/logos).
9. **Banner Home** — upload slot 1 with image; confirm table preview + customer home hero (`GET /offer/banner-home` returns `https://storage.googleapis.com/.../banner-home/...`). See [`docs/GCS_MEDIA_MAINTENANCE_PLAN.md`](./GCS_MEDIA_MAINTENANCE_PLAN.md).

## GCS media storage

All admin image uploads (banners, brands, categories, quests, withdraw slips, missing-order receipts) use **GCS** (`apps/api/src/media/`). Drive OAuth is **not** required for new uploads.

- **Public assets:** direct `https://storage.googleapis.com/...` URLs in Mongo.
- **Private assets:** `withdraw-slips/`, `missing-orders/` — admin previews via `/admin/stored-media/stream?ref=...`.
- **Legacy Drive ids:** still supported until migrated (`npm run media:migrate-to-gcs -w gogocash-api`).

Local API: set `GCS_CATALOG_BUCKET` + `GOOGLE_APPLICATION_CREDENTIALS` in `apps/api/.env`.
