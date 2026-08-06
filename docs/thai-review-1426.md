# Thai review — #1426 rating page

Six strings shipped to `main` across #1520 and #1531 have **no catalog equivalent to derive from**, so their Thai is composed rather than reused. Everything else on the page reuses human-authored Thai and needs no review.

**These reach real members the moment `main` is promoted to preview.** Nothing is deployed yet.

## What to check

For each row: is the Thai natural, and is it the right register for a rewards page? The English is fixed — only the Thai is in question.

`{tier}`, `{points}`, `{current}`, `{max}` are runtime placeholders. They must survive verbatim in any rewrite, and a translation may reorder them but must not drop one.

| # | Key | English | Thai (current) | Where it renders | Basis |
| - | --- | ------- | -------------- | ---------------- | ----- |
| 1 | `mobileRatingAtTopTier` | `You're at {tier}!` | `คุณอยู่ระดับ {tier} แล้ว!` | Hero, only at the top of the ladder (Platinum) | Derived from `creditScore.alreadyTrusted` (`คุณอยู่ระดับ Silver ขึ้นไปแล้ว! 🎉`), dropping "or higher" and the emoji |
| 2 | `mobileRatingTopTierMember` | `You're a {tier} member!` | `คุณเป็นสมาชิกระดับ {tier}!` | Boost card, only at the top of the ladder | Composed. `สมาชิก` for "member" is used 54× elsewhere |
| 3 | `mobileRatingTiersTitle` | `Tiers` | `ระดับสมาชิก` | Tier-ladder section heading | Composed. **Note:** the repo's word for "Tier" is plain `ระดับ` (`membership.tableTier`). Mine adds `สมาชิก`. Deliberate — a bare `ระดับ` reads thin as a section heading — but worth a second opinion |
| 4 | `mobileRatingTierRange` | `{current} – {max} pts` | `{current} – {max} คะแนน` | Each ladder rung's score band | `คะแนน` for "pts" matches `creditScore.progressLabel` (`{current} / 1000 คะแนน`). Low risk |
| 5 | `mobileRatingBenefitVipSupport` | `VIP support` | `ซัพพอร์ตระดับ VIP` | Benefits list, Platinum only | **Corrected during audit.** Was `การดูแลระดับ VIP`, which used `ดูแล` while the sibling row `priority_support` renders `ซัพพอร์ตลูกค้าแบบเร่งด่วน` — two different words for "support" in one list. Now aligned to `ซัพพอร์ต` |
| 6 | `mobileRatingBenefitEarlyAccess` | `Early access` | `เข้าถึงก่อนใคร` | Benefits list, Platinum only | Composed. **Note:** the repo uses `เข้าถึงก่อน` for early access three times, but always with a duration (`เข้าถึงก่อน 6 ชม.`). With no duration, a bare `เข้าถึงก่อน` reads unfinished, hence `ก่อนใคร` ("before anyone"). Worth confirming |

## Files

- `apps/app/src/messages/mobile-overlay.th.json` — the Thai values
- `apps/app/src/messages/mobile-overlay.en.json` — the English keys, **do not edit** (the English value is the lookup key; changing a character detaches it from the catalog and silently reverts that string to English)

## How to change one

Edit the Thai value only, then:

```bash
cd apps/app && npx vitest run --config vitest.config.ts src/__tests__/i18n-wave2-tc-coverage.test.ts src/__tests__/i18n-screen-copy-coverage.test.ts src/__tests__/rating-benefits.test.ts
```

`rating-benefits.test.ts` asserts every benefit key resolves to something other than its English — so an accidentally emptied value fails rather than silently falling back.

Do **not** edit `packages/i18n/messages/th.json`: it is synced read-only and overwritten by `npm run sync:i18n`.

## Why this list is short

The page has far more Thai than these six. The rest resolves through strings a human already wrote — either in the web catalog or the existing mobile overlay — because the benefit-key vocabulary was deliberately chosen to reuse copy that already ships translated. Only these six had nothing to reuse.
