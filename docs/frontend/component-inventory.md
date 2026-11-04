# Frontend component inventory

This page lists every file in the four component folders of the customer app and the admin: how many files import it, which screens reach it, and whether the old design, the new design or both use it. It then maps where the old parts, the v2 parts and the design guide kit do the same job, lists the dead candidates with the searches behind them, names every user of `@gogocash/brand-shell`, and maps each old admin `components/ui` part to its redesign kit part. It is Phase 0a (#3344) of the shared components epic #3343 and feeds #3351, #3352, the admin retire tickets #4381 to #4392 and the parked library decision #3360. It only reads code; nothing was changed to make it.

Every number comes from `main` at `f6cbbda94` (1 Nov 2026, 13:32 ICT). The sibling Phase 0 pages are the [frontend performance baseline](perf-baseline.md) (#3346) and the [token drift audit](token-drift-audit.md) (#3345).

## Summary

| Folder | Files | Lines | Both designs | New design only | Old design only | Other |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `apps/app/src/components/` (without `v2/`) | 113 | 24,900 | 109 | 2 | 1 | 1 file of types only |
| `apps/app/src/components/v2/` | 29 | 5,276 | 1 | 28 | 0 | |
| `apps/app/src/design/guide/` | 27 | 3,057 | 18 | 9 | 0 | |
| `apps/admin/src/components/ui/` | 17 | 1,286 | 15 | 0 | 2 | 7 test files beside them |

"Both designs" means a route reaches the file with every design piece on and also with every piece off; the columns are defined under [Old design, new design, both](#old-design-new-design-both). In the customer app the new design is what production ships. In the admin it is the reverse: production runs the classic admin, and "every piece on" is the end state of the switch-over.

- **Nothing in the four folders is unused.** Every one of the 186 files has a run-time importer except `BirthDateField.types.ts`, which holds only types. The duplicates hide behind the design checks: 77 `isDesignMixOn(...)` calls on 76 lines in 47 files of `apps/app`, counting run-time code only (tests and `designMix.ts` itself left out; with tests, a search finds 85 on 84 lines in 51 files).
- **Desktop web still draws the old design.** Most guide pages switch on only below 1024 px (`!isDesktop && isDesignMixOn(...)`), so the old pages stay live on desktop. Of the 109 old `components/` files reached in both designs, 98 are also reached on phones in the new design; 9 are reached on phones only in the old design and stay in use on desktop ([table](#old-phone-design-only-still-drawn-on-desktop)); and 2 are desktop-only in both designs.
- **The v2 folder is new-design only.** 28 of its 29 files are reached only with design pieces on; the 29th, `shops/shopListV2Model.ts`, is a list model the old shop lists also call.
- **Dead candidates.** In the four folders: `components/WalletRevealOverlay.tsx` (drawn only by the old dock) and, in the admin, `dropdown/Dropdown.tsx` and `dropdown/DropdownItem.tsx` (classic header only, so still live in production until the admin frame switches). Inside live files, 21 exports in 7 files are used nowhere. Outside the folders, 19 more files turned up on the way ([list](#found-outside-the-four-folders)).
- **Overlaps.** 14 jobs have two or three implementations across the old parts, v2 and the guide kit. The guide kit has no card, status chip, skeleton or page header part, so guide pages draw those inline.
- **brand-shell.** `apps/app` imports it at run time in 5 files, all reached from the root layout, and in 6 test files; it reads navigation, destinations, theme preference and social icons, but no tokens. `apps/admin` does not use it.
- **Admin.** With every admin piece on, two redesign files still reach old parts: `member/MemberReferralsPage.tsx` imports the old `Modal` and reuses a classic panel built on the old `CopyButton` (since #5457 on 4 Nov it draws that panel in the kit Dialog and imports no old `Modal`; #5468 redraws the panel), and `brands/brandPage/BrandInfoSection.tsx` imports two helpers and a type from the classic `components/brand/BrandInfoCard.tsx`, which imports the old `Control`. Five admin routes that use old parts are in no retire ticket's route list.

## How the numbers were made

### Source and tools

| Item | Value |
| --- | --- |
| Commit | `f6cbbda94e686de9852c80aec2af94078c847c9d` on `main` ("docs(frontend): record the customer web and admin first-load JavaScript baseline (#3346) (#5033)"), committed 1 Nov 2026, 13:32 ICT |
| Input | `git archive` of `apps/`, `packages/` and `scripts/` at that commit, so only tracked files |
| Parser | TypeScript 6.0.3 compiler API (`createSourceFile` only: no type checking, nothing executed), Node.js v26.13.0 |
| Files parsed | 7,447 code files (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`) in `apps/app`, `apps/admin`, `apps/api`, `packages` and `scripts` |
| Scripts | The analysis scripts (Node, on the TypeScript parser) are not in the repository. The importer, test-file and design-check counts can be re-derived by search; the spot checks below show how. The Design and Screens columns cannot: they come from the reachability walk, whose exact rules are the next three sections. |

### What counts as an importer

- A **run-time importer** is a file outside the tests that names the file in a static `import`, a dynamic `import("...")` or a `require("...")`, and uses at least one imported binding as a value. `@mobile/*` (apps/app) and `@/*` (apps/admin) resolve through each app's tsconfig `paths`. A specifier without a platform suffix counts for every variant that exists: `@mobile/components/BirthDateField` counts for both `BirthDateField.tsx` and `BirthDateField.native.tsx`.
- An import whose bindings are only used as types, or an `import type`, is **type-only** and is shown apart.
- `export { X } from "..."` re-exports: the re-exporting file is shown as "re-exported by", and a file that imports the re-exported name counts as **via re-export**. Six files re-export one to four names each from these folders; none is an index barrel.
- **Test files** are `__tests__/`, `*.test.*`, `*.spec.*`, `e2e/`, `test-support/`, `lint-fixtures/` and the vitest and Playwright configs. The "Test files" column counts test files that import the file, mock it (`vi.mock`, `jest.mock`), or name its path in a string: a string literal, or the literal text of a template, that contains the file's path below the app's `src/` folder, with or without the extension, at the start or after a `/` and not running on into a longer name. So `components/Toast.tsx`, `../components/Toast.tsx`, `${root}/src/components/Toast.tsx` and `from "@mobile/components/Toast"` all name `components/Toast.tsx`. Tests that walk a whole folder are not counted per file: most are guards that look for a pattern and pass whether a file exists or not, but `home-design-parity.test.ts` is not (see `BottomNavIcon.tsx` under [Found outside the four folders](#found-outside-the-four-folders)).
- `apps/api` and the root `scripts/` count as **tooling**. Nothing in the four folders is used there.
- **Lines** are newline counts (`wc -l`).

### What "screens that reach it" means

- The roots are every file under `apps/app/app/` (expo-router makes each one a route; there are 95) plus the three layouts that `app.config.js` names for the home-screen widget and the Live Activity, 98 in all. In the admin they are the 112 Next.js app-router files under `apps/admin/src/app/`: 101 `page`, 5 `layout`, 1 `error`, 1 `not-found` and 4 API `route` files.
- A screen reaches a file when a chain of run-time imports leads from its route file to it. A route file's own re-export counts, because the router reads its default export. Elsewhere a re-export counts only for importers that import the re-exported name.
- The column counts the routes that reach the file in either design; the Design column says which design. Pages are shown as paths with groups removed (`app/(tabs)/wallet.tsx` is `/wallet`), at most four, then "+N"; layouts keep their groups (`(tabs)/_layout`). "all (root layout)" means `apps/app/app/_layout.tsx` reaches the file, so it can appear on any screen.
- Nothing is loaded by a computed path: every dynamic `import()` and `require()` in both apps takes a string literal, and the admin's `next/dynamic` calls wrap literal imports, so all of them are in the counts. Route strings such as `router.push("/wallet")` load route files, and every route file is a root.

### Old design, new design, both

The customer design mix (`apps/app/src/design/designMix.ts`) is fixed at build time. Production builds leave `EXPO_PUBLIC_DESIGN_MIX` empty, which turns every piece on: the new design, the default since 23 Oct (#3915). `none` turns every piece off: the old design, which both app vitest configs pin. For every run-time import the script records the condition under which the importer uses an imported binding, from these constructs only: `if`/`else`; an `if` without `else` whose branch always ends in `return` or `throw`, which guards the statements after it; `? :`; `&&`, `||` and `!`; a local `const` whose value contains a design check (followed up to five steps); a named local function or component, which runs under the conditions of the places that use it (an inline callback runs where it is written); and JSX, `dynamic(...)` or `lazy(...)` held in a local `const`, which render or load where the constant is used. `switch` statements and props passed between files are not followed. The script then walks the graph with every `isDesignMixOn(...)` check true and again with every check false, each time once for phones and once for desktop (every `isDesktop` in the app means `width >= mobileShellLayout.desktopBreakpoint`, 1024). Every other condition (a feature flag, a prop, `Platform.OS`) is free: an import counts when some choice of the free conditions makes its condition true, judged one import at a time, and an import with more than 16 free conditions counts as used.

| Design | Meaning |
| --- | --- |
| both | Reached with every piece on and with every piece off. |
| both; phones: old design only | With every piece on, only desktop widths reach it; phones reach it only in the old design. |
| both; desktop only | Only desktop widths reach it, in both designs. |
| new only | Reached only with pieces on. |
| **old only** | Reached only with every piece off: dead once that piece's old code goes. |
| **neither** | Reached only with a mixed list, such as one piece on and another off. No lane sets one. |
| types only | No run-time importer; imported for its types. |

Two facts about the code are built in. Only `app/golink.tsx` provides the v2 shell context, so `useCustomerShellVariant()` answers "v2" only there, with `goLink` on, below 1024 px. And a prop of a local component counts as known when every call site in that file passes a string literal; this is how `<ShopExploreRelated variant="v2" />` in `CustomerShopDetailScreen.tsx` is resolved.

The admin walk is the same with `isAdminDesignMixOn(...)` (`apps/admin/src/config/adminDesignMix.ts`; 43 calls in 35 files outside tests, 46 in 36 with them): every piece off is the classic admin that production runs, every piece on is the end state of the switch-over.

Limits. Free conditions make "both" and the screen lists upper bounds: the walk can reach a file through a branch no real user sees, such as a feature flag that is off on every lane. A screen that picks its body from a route prop counts as reaching every file any of its branches uses: `CustomerDiscoveryScreen.tsx` serves `/brand`, `/category`, `/coupons`, `/discover` and `/shops` through one `switch`, and `CustomerMoneyActionScreen.tsx` serves `/withdraw`, `/withdraw/my-cashback` and `/method/create` by `mode`, so their routes share one screen list. "old only", "new only" and "neither" are firm: no path exists in the other setting. Counting is per file, not per export, so a file is reached when any of its exports is used; [exports nothing uses](#exports-nothing-uses-inside-live-files) are listed separately.

### Spot checks

Four counts from this page, re-derived with `git grep` (tests left out): three direct-importer counts and the design checks.

```sh
git grep -l -E "['\"](@mobile/components/MotionPressable|\.{1,2}/([.][.]/)*(components/)?MotionPressable)['\"]" f6cbbda94 -- apps/app \
  | grep -v -E "__tests__|\.test\.|/e2e/" | wc -l   # 158
git grep -l -E "['\"](@mobile/design/guide/GuideControls|\./GuideControls)['\"]" f6cbbda94 -- apps/app \
  | grep -v -E "__tests__|\.test\.|/e2e/" | wc -l   # 58; the table adds 1 importer via a re-export
git grep -l -E "['\"](@/components/ui/modal|(\.\./)+ui/modal|\.\./modal)['\"]" f6cbbda94 -- apps/admin \
  | grep -v -E "\.test\." | wc -l                    # 26
git grep -n "isDesignMixOn(" f6cbbda94 -- apps/app ":(exclude)apps/app/src/design/designMix.ts" \
  ":(exclude)**/__tests__/**" ":(exclude)**/*.test.*" | wc -l   # 76 lines; with -l, 47 files
```

## Customer app: `src/components/` (113 files)

101 files at the top level and 12 in `golink/`, `layout/` and `shop/`. `v2/` has its own table below.

| File | Lines | Run-time importers | Test files | Design | Screens that reach it |
| --- | ---: | ---: | ---: | --- | --- |
| `AccountPageShell.tsx` | 1329 | 18 (re-exported by 1) | 31 | both | 45: `/activity`, `/age-verification`, `/brand`, `/category` +41 |
| `AmountStillOwedNotice.tsx` | 56 | 2 | 0 | both | 18: `/credit-score`, `/language`, `/login`, `/membership` +14 |
| `AppearanceSection.tsx` | 173 | 1 | 3 | both; phones: old design only | 1: `/language` |
| `AppOpenPopupModal.tsx` | 354 | 1 | 2 | both | 1: `/` |
| `BiometricUnlockSection.tsx` | 256 | 2 | 1 | both | 1: `/language` |
| `BirthDateField.native.tsx` | 97 | 4 | 0 | both | 5: `/age-verification`, `/missing-orders`, `/profile`, `/profile/info` +1 |
| `BirthDateField.tsx` | 89 | 4 | 0 | both | 5: `/age-verification`, `/missing-orders`, `/profile`, `/profile/info` +1 |
| `BirthDateField.types.ts` | 32 | 0 (+2 type-only) | 0 | types only | none |
| `bottomNavScrollCollapse.ts` | 296 | 13 | 2 | both | 51: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +47 |
| `BrandCard.tsx` | 634 | 11 | 19 | both | 15: `/`, `/brand`, `/category`, `/category/[name]` +11 |
| `brandCardMetrics.ts` | 425 | 7 (+4 via re-export, re-exported by 1) | 20 | both | all (root layout) |
| `BrandDetailLink.tsx` | 32 | 12 | 0 | both | 15: `/`, `/brand`, `/category`, `/category/[name]` +11 |
| `BrandLogoTile.tsx` | 204 | 8 | 6 | both | 15: `/`, `/brand`, `/category`, `/category/[name]` +11 |
| `CarouselDots.tsx` | 129 | 3 | 2 | both | 6: `/`, `/brand`, `/category`, `/coupons` +2 |
| `CarouselRail.tsx` | 91 | 1 | 1 | both | 1: `/` |
| `CategoryGlyph.tsx` | 32 | 8 | 2 | both | 8: `/`, `/brand`, `/category`, `/category/[name]` +4 |
| `ContactSupportSection.tsx` | 60 | 3 | 4 | both | 11: `/credit-score`, `/faqs`, `/favorite`, `/language` +7 |
| `CustomerCookieConsentBanner.tsx` | 672 | 5 | 9 | both | 7: `/`, `/login`, `/privacy-notice`, `/profile` +3 |
| `CustomerDesktopBrandLink.tsx` | 95 | 2 | 4 | both | all (root layout) |
| `CustomerDesktopFooter.tsx` | 405 | 10 | 5 | both | all (root layout) |
| `CustomerDesktopFooterSlot.tsx` | 45 | 13 | 3 | both | all (root layout) |
| `CustomerDesktopHeader.tsx` | 482 | 6 | 3 | both | all (root layout) |
| `CustomerDesktopRouteChrome.tsx` | 79 | 1 | 4 | both | all (root layout) |
| `CustomerFaqAccordion.tsx` | 206 | 3 (+5 type-only) | 2 | both; phones: old design only | 3: `/faqs`, `/missing-orders`, `/referral` |
| `CustomerLineOfficialFab.tsx` | 117 | 3 | 2 | both; desktop only | 3: `/`, `/privacy-notice`, `/terms-of-service` |
| `CustomerLocaleRegionControl.tsx` | 273 | 1 | 3 | both | all (root layout) |
| `CustomerLocaleRegionSheet.tsx` | 151 | 2 | 1 | both | 2: `/`, `/language` |
| `CustomerMobileBottomNav.tsx` | 1188 | 12 (re-exported by 1) | 25 | both | 51: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +47 |
| `CustomerProfileBar.tsx` | 167 | 1 | 2 | both | all (root layout) |
| `CustomerProfileMenu.tsx` | 533 | 1 | 8 | both | all (root layout) |
| `CustomerProfileNav.tsx` | 157 | 1 | 1 | both | all (root layout) |
| `CustomerRouteState.tsx` | 478 | 25 | 10 | both | all (root layout) |
| `CustomerSectionTabs.tsx` | 196 | 8 | 8 | both | 12: `/method/create`, `/missing-invite`, `/missing-orders`, `/privacy-notice` +8 |
| `CustomerSignInNavGraphic.tsx` | 50 | 1 | 1 | both | all (root layout) |
| `DesktopHeaderSearch.tsx` | 241 | 1 | 7 | both | all (root layout) |
| `FavoriteBrandsHero.tsx` | 173 | 1 | 5 | both; phones: old design only | 1: `/favorite` |
| `FeatureBetaBadge.tsx` | 39 | 3 | 0 | both | all (root layout) |
| `GoGoPassAvatar.tsx` | 100 | 4 | 2 | both | all (root layout) |
| `GoGoPassBadge.tsx` | 45 | 2 | 2 | both | all (root layout) |
| `GoGoPassMark.tsx` | 62 | 3 | 2 | both | all (root layout) |
| `golink/GoLinkGuidelineIllustrations.tsx` | 243 | 1 | 2 | both | 2: `/`, `/golink` |
| `goLinkNavTab.tsx` | 56 | 1 | 2 | both | 51: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +47 |
| `GradientFill.tsx` | 83 | 17 (+2 type-only) | 3 | both | all (root layout) |
| `gradientStop.ts` | 17 | 1 | 1 | new only | 4: `/`, `/golink`, `/shop/[id]`, `/wallet/updates` |
| `guideUrlPolicy.ts` | 72 | 1 | 1 | both | 11: `/credit-score`, `/faqs`, `/favorite`, `/language` +7 |
| `GuideWebContent.native.tsx` | 82 | 1 | 3 | both | 11: `/credit-score`, `/faqs`, `/favorite`, `/language` +7 |
| `GuideWebContent.tsx` | 96 | 1 | 4 | both | 11: `/credit-score`, `/faqs`, `/favorite`, `/language` +7 |
| `HapticsSection.tsx` | 89 | 1 | 1 | both; phones: old design only | 1: `/language` |
| `InviteCodeField.tsx` | 359 | 2 | 3 | both | 4: `/login`, `/profile`, `/register`, `/wallet` |
| `InviteRecordSection.tsx` | 203 | 1 | 1 | both | 1: `/privacy-center` |
| `KeyboardAwareScreen.tsx` | 82 | 15 | 7 | both | 44: `/account-setup`, `/activity`, `/age-verification`, `/auth/action` +40 |
| `LanguageRegionSection.tsx` | 172 | 1 | 3 | both; phones: old design only | 1: `/language` |
| `layout/DualPaneLayout.tsx` | 134 | 3 | 1 | both | 3: `/dev/dual-pane-preview`, `/gototrack/merchant/[id]`, `/shop/[id]` |
| `layout/GoGoTrackDualPaneList.tsx` | 115 | 1 | 1 | both | 1: `/gototrack/merchant/[id]` |
| `layout/ShopDualPaneList.tsx` | 105 | 1 | 1 | both | 1: `/shop/[id]` |
| `LearnCenterViewer.tsx` | 252 | 3 | 4 | both | 11: `/credit-score`, `/faqs`, `/favorite`, `/language` +7 |
| `LineAppIcon.tsx` | 21 | 1 | 0 | both; phones: old design only | 1: `/language` |
| `LineMiniAppSignInSetupCard.tsx` | 103 | 3 | 2 | both | 2: `/profile`, `/profile/info` |
| `LineMiniAppStoreLaunchCard.tsx` | 292 | 2 | 1 | both | 1: `/` |
| `LinkMyCashbackConnectorDots.tsx` | 104 | 1 | 2 | both | 2: `/link-mycashback`, `/link-mycashback/my-cashback-sign-in` |
| `LinkMyCashbackConnectorRow.tsx` | 82 | 2 | 2 | both | 2: `/link-mycashback`, `/link-mycashback/my-cashback-sign-in` |
| `ListFilterBar.tsx` | 336 | 5 | 7 | both | 5: `/favorite`, `/missing-invite`, `/missing-orders`, `/referral` +1 |
| `ListPagination.tsx` | 174 | 5 | 1 | both | 4: `/activity`, `/missing-orders`, `/referral`, `/wallet` |
| `LocaleRegionPrimitives.tsx` | 96 | 4 (re-exported by 1) | 2 | both | all (root layout) |
| `logoRetryPolicy.ts` | 24 | 1 | 1 | both | 15: `/`, `/brand`, `/category`, `/category/[name]` +11 |
| `LogoutConfirmCard.tsx` | 180 | 2 | 3 | both | 45: `/activity`, `/age-verification`, `/brand`, `/category` +41 |
| `MaskedUserIdRow.tsx` | 124 | 1 | 4 | both | 45: `/activity`, `/age-verification`, `/brand`, `/category` +41 |
| `MissingFriendReportList.tsx` | 164 | 1 | 1 | both | 1: `/missing-invite` |
| `MissingInviterClaimCard.tsx` | 259 | 1 | 3 | both | 1: `/missing-invite` |
| `MotionPressable.tsx` | 219 | 158 | 4 | both | all (root layout) |
| `NavigationBarSection.tsx` | 189 | 2 | 3 | both | 1: `/language` |
| `openExternalUrl.ts` | 15 | 12 | 10 | both | 30: `/auth/line-callback`, `/credit-score`, `/faqs`, `/favorite` +26 |
| `OsGrantChecklistSection.tsx` | 277 | 3 | 2 | both | 2: `/language`, `/privacy-center` |
| `PaidOnlyWithdrawNotice.tsx` | 57 | 4 | 1 | both | 21: `/credit-score`, `/language`, `/login`, `/membership` +17 |
| `PayoutDetailCorrectionPanel.tsx` | 282 | 1 | 6 | both | 1: `/wallet` |
| `PayoutMethodCard.tsx` | 343 | 2 | 6 | both | 1: `/method` |
| `ProfileAvatarImage.tsx` | 70 | 8 | 2 | both | all (root layout) |
| `ProfileHeroCard.tsx` | 504 | 1 | 9 | both | 3: `/profile`, `/profile/info`, `/profile/mycashback` |
| `ProfileInfoPanel.tsx` | 2075 | 3 (re-exported by 1) | 25 | both | 3: `/profile`, `/profile/info`, `/profile/mycashback` |
| `profileMenuIcons.ts` | 65 | 4 | 4 | both | all (root layout) |
| `ProfileMyCashbackLinkSection.tsx` | 199 | 1 | 5 | both | 1: `/profile/mycashback` |
| `ProfileSocialBrandIcons.tsx` | 109 | 2 (+1 type-only) | 1 | both | 3: `/profile`, `/profile/info`, `/profile/mycashback` |
| `ProfileStatusPill.tsx` | 106 | 1 | 4 | both | 3: `/profile`, `/profile/info`, `/profile/mycashback` |
| `ProfileSubPageFrame.tsx` | 448 | 27 | 17 | both | 35: `/activity`, `/age-verification`, `/brand`, `/category` +31 |
| `PushPermissionPrimer.tsx` | 230 | 2 | 2 | both | 1: `/language` |
| `QuestCoinIcon.tsx` | 53 | 2 | 0 | both | 5: `/`, `/quest`, `/quest/[questId]`, `/quest/history` +1 |
| `QuestListCard.tsx` | 303 | 1 | 2 | both | 1: `/quest` |
| `RegionPickerList.tsx` | 97 | 2 | 3 | both | all (root layout) |
| `shop/CashbackTipHighlightCard.tsx` | 114 | 1 | 1 | both | 1: `/shop/[id]` |
| `shop/CashbackTipIllustration.tsx` | 163 | 2 | 1 | both | 1: `/shop/[id]` |
| `shop/CashbackTipTextCard.tsx` | 63 | 1 | 1 | both | 1: `/shop/[id]` |
| `shop/catalogCopy.ts` | 5 | 3 | 0 | both | 1: `/shop/[id]` |
| `shop/ShopCashbackTipsPanel.tsx` | 83 | 1 | 1 | both | 1: `/shop/[id]` |
| `shop/shopCashbackTipsTypes.ts` | 51 | 2 (+4 type-only) | 1 | both | 1: `/shop/[id]` |
| `shop/ShopCouponDeals.tsx` | 766 | 2 | 7 | both | 6: `/brand`, `/category`, `/coupons`, `/discover` +2 |
| `shop/useShopCouponEngagement.ts` | 92 | 1 | 0 | new only | 1: `/shop/[id]` |
| `ShopRedirectOverlay.tsx` | 409 | 3 | 8 | both | 3: `/`, `/golink`, `/shop/[id]` |
| `ShortcutCard.tsx` | 279 | 3 | 3 | both | 11: `/credit-score`, `/faqs`, `/favorite`, `/language` +7 |
| `ShortcutCardGroup.tsx` | 136 | 8 | 5 | both | 10: `/credit-score`, `/faqs`, `/favorite`, `/language` +6 |
| `SignOutEverywhereSection.tsx` | 251 | 2 | 1 | both | 1: `/language` |
| `Skeleton.tsx` | 352 | 8 | 2 | both | all (root layout) |
| `SocialBrandIcons.tsx` | 59 | 1 | 0 | both; phones: old design only | 1: `/referral` |
| `SpendDatePicker.tsx` | 558 | 1 | 5 | both | 1: `/spend` |
| `SpendMediaPermissionPrimer.tsx` | 179 | 1 | 1 | both | 1: `/spend` |
| `SpendNewCategorySheet.tsx` | 377 | 1 | 3 | both | 1: `/spend` |
| `SponsoredMissionCard.tsx` | 136 | 1 | 1 | both; phones: old design only | 4: `/quest`, `/quest/[questId]`, `/quest/history`, `/quest/leaderboard` |
| `SponsoredMissionsSection.tsx` | 35 | 1 | 1 | both; phones: old design only | 4: `/quest`, `/quest/[questId]`, `/quest/history`, `/quest/leaderboard` |
| `SpringPressable.tsx` | 93 | 43 | 0 | both | 32: `/`, `/credit-score`, `/faqs`, `/favorite` +28 |
| `StatusPill.tsx` | 114 | 4 | 4 | both | 4: `/missing-invite`, `/missing-orders`, `/referral`, `/wallet` |
| `TabletFrame.tsx` | 47 | 2 | 0 | both; desktop only | 2: `/privacy-notice`, `/terms-of-service` |
| `Toast.tsx` | 338 | 2 | 115 | both | all (root layout) |
| `WalletRevealOverlay.tsx` | 67 | 1 | 1 | **old only** | 51: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +47 |
| `WithdrawMethodEmptyIllustration.tsx` | 130 | 1 | 1 | both | 1: `/method` |

## Customer app: `src/components/v2/` (29 files)

The v2 shell switch is gone (#3915); these parts now show only where a design piece borrows them: the shop page (`shopPage`), Home's feed, flash sale, daily rewards and service grid (`homeMoreFeed`, `homeFlashSale`, `homeDailyRewards`, `homeServiceGrid`), GoLink (`goLink`), support chat (`supportChat`) and updates (`updatesHub`).

| File | Lines | Run-time importers | Test files | Design | Screens that reach it |
| --- | ---: | ---: | ---: | --- | --- |
| `brandCardGrid.ts` | 76 | 2 | 0 | new only | 2: `/`, `/flash-sale` |
| `chat/ChatComposerV2.tsx` | 179 | 1 | 1 | new only | 1: `/wallet/support` |
| `chat/ChatSheetV2.tsx` | 102 | 2 | 0 | new only | 1: `/wallet/support` |
| `chat/chatTokens.ts` | 44 | 2 | 2 | new only | 1: `/wallet/support` |
| `chat/ContextCardV2.tsx` | 143 | 1 | 0 | new only | 1: `/wallet/support` |
| `chat/DateChipV2.tsx` | 43 | 1 | 0 | new only | 1: `/wallet/support` |
| `chat/MessageBubbleV2.tsx` | 293 | 2 | 2 | new only | 1: `/wallet/support` |
| `chat/ScrollToLatestV2.tsx` | 76 | 1 | 0 | new only | 1: `/wallet/support` |
| `chat/SupportWelcomeHeaderV2.tsx` | 184 | 1 | 1 | new only | 1: `/wallet/support` |
| `chat/SystemLineV2.tsx` | 54 | 1 | 0 | new only | 1: `/wallet/support` |
| `chat/TopicChipsV2.tsx` | 79 | 1 | 0 | new only | 1: `/wallet/support` |
| `IllustrationCard.tsx` | 88 | 2 | 0 | new only | 2: `/`, `/golink` |
| `SectionHeaderV2.tsx` | 98 | 8 | 0 | new only | 2: `/`, `/shop/[id]` |
| `serviceArt/ArtSvg.tsx` | 80 | 1 | 0 | new only | 4: `/`, `/golink`, `/shop/[id]`, `/wallet/updates` |
| `serviceArt/resolveServiceArt.ts` | 117 | 1 (+1 type-only) | 1 | new only | 4: `/`, `/golink`, `/shop/[id]`, `/wallet/updates` |
| `serviceArt/ServiceArt.tsx` | 32 | 6 | 0 | new only | 4: `/`, `/golink`, `/shop/[id]`, `/wallet/updates` |
| `serviceArt/serviceArtShapes.ts` | 477 | 4 | 1 | new only | 4: `/`, `/golink`, `/shop/[id]`, `/wallet/updates` |
| `ServiceBankIcon.tsx` | 69 | 1 | 0 | new only | 1: `/` |
| `ServiceTile.tsx` | 238 | 1 | 0 | new only | 1: `/` |
| `ShimmerBlock.tsx` | 128 | 11 | 0 | new only | 6: `/`, `/flash-sale`, `/golink`, `/shop/[id]` +2 |
| `shops/BackToTopPill.tsx` | 129 | 1 | 0 | new only | 1: `/` |
| `shops/BrandCardV2.tsx` | 997 | 1 | 0 | new only | 1: `/shop/[id]` |
| `shops/SearchPillV2.tsx` | 341 | 3 | 1 | new only | 3: `/flash-sale`, `/wallet/support`, `/wallet/updates` |
| `shops/ShopListStates.tsx` | 435 | 2 | 0 | new only | 2: `/`, `/flash-sale` |
| `shops/shopListV2Model.ts` | 426 | 14 (+2 type-only) | 1 | both | 19: `/`, `/brand`, `/category`, `/category/[name]` +15 |
| `SparkleField.tsx` | 167 | 2 | 0 | new only | 2: `/`, `/golink` |
| `StatusChip.tsx` | 54 | 10 | 0 | new only | 5: `/`, `/referral`, `/shop/[id]`, `/wallet/support` +1 |
| `SurfaceCard.tsx` | 47 | 15 | 0 | new only | 6: `/`, `/flash-sale`, `/referral`, `/shop/[id]` +2 |
| `useSessionEntrance.ts` | 80 | 17 | 20 | new only | 6: `/`, `/flash-sale`, `/golink`, `/shop/[id]` +2 |

## Customer app: `src/design/guide/` (27 files)

The design guide kit the owner approved on 8 Oct (#3561). 18 of its 27 files are reached in both designs because screens that do not branch on the design use them directly, for example `src/howItWorks/HowItWorksScreen.tsx` and the LINE sign-in callback (`src/screens/CustomerLineAuthCallbackScreen.tsx`).

| File | Lines | Run-time importers | Test files | Design | Screens that reach it |
| --- | ---: | ---: | ---: | --- | --- |
| `countUpModel.ts` | 56 | 2 | 2 | new only | 8: `/credit-score`, `/method/create`, `/quest`, `/quest/[questId]` +4 |
| `GuideAnimatedNumber.tsx` | 122 | 4 | 2 | new only | 5: `/credit-score`, `/quest`, `/quest/[questId]`, `/quest/history` +1 |
| `GuideBlocks.tsx` | 322 | 19 | 8 | both | 27: `/credit-score`, `/faqs`, `/favorite`, `/gototrack` +23 |
| `GuideCollapse.tsx` | 103 | 4 | 1 | new only | 6: `/faqs`, `/membership`, `/method/create`, `/referral` +2 |
| `GuideControls.tsx` | 379 | 58 (+1 via re-export, re-exported by 1) | 3 | both | 48: `/`, `/age-verification`, `/auth/action`, `/auth/line-callback` +44 |
| `GuideCouponCard.tsx` | 71 | 2 | 0 | new only | 2: `/`, `/shop/[id]` |
| `GuideDock.tsx` | 116 | 1 | 3 | new only | 51: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +47 |
| `guideDockGlass.ts` | 35 | 1 | 1 | new only | 51: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +47 |
| `GuideGradient.tsx` | 51 | 13 | 0 | both | all (root layout) |
| `guideGradientEdge.ts` | 58 | 1 | 1 | new only | 4: `/quest`, `/quest/[questId]`, `/quest/history`, `/quest/leaderboard` |
| `GuideMotion.tsx` | 167 | 19 | 2 | both | 62: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +58 |
| `guideSegmentedModel.ts` | 34 | 4 | 2 | both | 58: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +54 |
| `GuideServiceTile.tsx` | 129 | 3 | 1 | new only | 2: `/`, `/services` |
| `guideShareCopy.ts` | 19 | 5 | 1 | both | 7: `/quest`, `/quest/[questId]`, `/quest/history`, `/quest/leaderboard` +3 |
| `guideShareModel.ts` | 53 | 4 | 1 | both | 7: `/quest`, `/quest/[questId]`, `/quest/history`, `/quest/leaderboard` +3 |
| `GuideShareSheet.tsx` | 292 | 4 | 2 | both | 7: `/quest`, `/quest/[questId]`, `/quest/history`, `/quest/leaderboard` +3 |
| `GuideSheet.tsx` | 326 | 37 | 8 | both | 40: `/`, `/age-verification`, `/auth/line-callback`, `/brand` +36 |
| `guideSheetModel.ts` | 17 | 1 | 1 | both | 40: `/`, `/age-verification`, `/auth/line-callback`, `/brand` +36 |
| `GuideShops.tsx` | 162 | 9 | 2 | both | 17: `/`, `/brand`, `/category`, `/category/[name]` +13 |
| `guideStopColor.ts` | 12 | 1 | 1 | both | all (root layout) |
| `GuideText.tsx` | 27 | 83 | 5 | both | 62: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +58 |
| `guideToastCopy.ts` | 11 | 3 | 1 | both | 21: `/`, `/brand`, `/category`, `/category/[name]` +17 |
| `guideTokens.ts` | 200 | 66 (+16 type-only) | 15 | both | all (root layout) |
| `useCountUp.ts` | 131 | 5 | 1 | new only | 8: `/credit-score`, `/method/create`, `/quest`, `/quest/[questId]` +4 |
| `useGuide.ts` | 40 | 87 | 0 | both | 62: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +58 |
| `useGuideFavoriteToggle.ts` | 28 | 2 | 0 | both | 17: `/`, `/brand`, `/category`, `/category/[name]` +13 |
| `useSlidingThumb.ts` | 96 | 2 | 0 | both | 55: `(tabs)/_layout`, `/`, `/activity`, `/age-verification` +51 |

## Admin: `src/components/ui/` (17 files)

"Classic routes" are the routes that reach the file with every piece off, which is production today. `(admin)/layout` is `app/(admin)/layout.tsx`, which wraps every page under `app/(admin)/`. The last column shows which of them still reach it with every piece on: those pages either have no redesign yet or reuse classic code from their redesign. The seven test files in the folder (`button/SearchBar.test.tsx`, `button/SortByDropdown.test.tsx`, `control/Control.test.tsx`, `modal/fullscreenChrome.source.test.ts`, `modal/modal.native-dialog.test.tsx`, `modal/nativeDialogCascade.css.test.ts`, `table/RowActionsMenu.test.tsx`) are counted in the "Test files" column. The [map to the redesign kit](#old-admin-componentsui-to-the-redesign-kit) is further down.

| File | Lines | Run-time importers | Test files | Classic routes that reach it | Routes that still reach it with every piece on |
| --- | ---: | ---: | ---: | --- | --- |
| `badge/Badge.tsx` | 73 | 15 | 1 | 14: `/banner/flash-sale`, `/banner/floating-widget`, `/brands` +11 | 10: `/banner/flash-sale`, `/brands`, `/customer-inbox` +7 |
| `button/Button.tsx` | 58 | 32 | 1 | 33: `/account-settings`, `/auth-providers`, `/banner` +30 | 21: `/brands`, `/brands/bulk-attach-tracking`, `/brands/create-brand` +18 |
| `button/PrimaryButton.tsx` | 34 | 8 | 1 | 8: `/brands`, `/brands/[id]`, `/credit-score` +5 | 7: `/brands`, `/credit-score`, `/membership` +4 |
| `button/SearchBar.tsx` | 20 | 12 | 1 | 13: `/brands`, `/coupon`, `/credit-score` +10 | 12: `/brands`, `/credit-score`, `/membership` +9 |
| `button/SecondaryButton.tsx` | 35 | 19 | 1 | 13: `/auth-providers`, `/brands`, `/brands/[id]` +10 | 10: `/brands`, `/conversion/rejection-notes`, `/conversion/test-orders` +7 |
| `button/SortByDropdown.tsx` | 18 | 11 | 1 | 12: `/brands`, `/credit-score`, `/membership` +9 | 12: `/brands`, `/credit-score`, `/membership` +9 |
| `button/SupportButton.tsx` | 24 | 10 | 0 | 25: `/activity`, `/admin-users`, `/banner` +22 | 18: `/admin-users`, `/brands`, `/category` +15 |
| `button/TextButton.tsx` | 20 | 1 | 0 | 1: `/withdraw/[id]` | 1: `/withdraw/[id]` |
| `control/Control.tsx` | 242 | 33 | 1 | 17: `/banner/flash-sale`, `/banner/floating-widget`, `/brands` +14 | 15: `/banner/flash-sale`, `/brands`, `/brands/brand/[brandId]/[country]` +12 |
| `control/controlTokens.ts` | 47 | 5 | 1 | 22: `/banner`, `/banner/all-brand-page`, `/banner/flash-sale` +19 | 17: `/banner/flash-sale`, `/brands`, `/brands/brand/[brandId]/[country]` +14 |
| `CopyButton.tsx` | 54 | 17 | 0 | 12: `/brands`, `/brands/[id]`, `/missing-orders` +9 | 9: `/brands`, `/quest`, `/quest/[questId]/edit` +6 |
| `dropdown/Dropdown.tsx` | 47 | 2 | 0 | 1: `(admin)/layout` | none |
| `dropdown/DropdownItem.tsx` | 46 | 2 | 0 | 1: `(admin)/layout` | none |
| `modal/index.tsx` | 232 | 26 | 7 | 24: `/admin-users`, `/banner`, `/banner/all-brand-page` +21 | 19: `/admin-users`, `/banner/flash-sale`, `/brands` +16 |
| `StatusTag.tsx` | 21 | 6 | 0 | 5: `/feature-status`, `/membership`, `/missing-orders` +2 | 3: `/membership`, `/search-config`, `/users/mycashback` |
| `table/index.tsx` | 79 | 3 | 0 | 5: `/brands`, `/dashboard`, `/quest` +2 | 4: `/brands`, `/quest`, `/quest/[questId]/edit` +1 |
| `table/RowActionsMenu.tsx` | 236 | 14 (+1 type-only) | 1 | 17: `/admin-users`, `/banner`, `/banner/all-brand-page` +14 | 11: `/admin-users`, `/brands`, `/category` +8 |

## Overlaps across the old parts, v2 and the guide kit

Fourteen jobs have more than one implementation in the customer app. Numbers in brackets are run-time importers; where a file holds several parts, they count the importers of that part by name.

| # | Job | Old (`src/components/`, `src/theme/`) | v2 (`src/components/v2/`) | Guide kit (`src/design/guide/`) |
| ---: | --- | --- | --- | --- |
| 1 | List row | `theme/dataListRow.ts` (2) | `ShopRowV2` in `shops/BrandCardV2.tsx` (0: never rendered) | `GuideMenuRow` (2) |
| 2 | Section header | `theme/sectionHeader.ts` (29) | `SectionHeaderV2` (8) | `GuideSection` (17) |
| 3 | Card | `theme/premiumPanelCard.ts` (7), `dataListCardStyle` | `SurfaceCard` (15), `IllustrationCard` (2) | none; `GuideMoneyCard` (2) is one money card |
| 4 | Status chip | `StatusPill` (4), `ProfileStatusPill` (1), `FeatureBetaBadge` (3), `GoGoPassBadge` (2) | `StatusChip` (10), `chat/DateChipV2` (1) | none; `GuidePill` (1) is a filter button |
| 5 | Skeleton | `Skeleton` (8) | `ShimmerBlock` (11), skeletons in `shops/ShopListStates.tsx` | none |
| 6 | Tabs | `CustomerSectionTabs` (8) | none | `GuideSegmented` (9) |
| 7 | Sheet | `CustomerLocaleRegionSheet` (2), `SpendNewCategorySheet` (1) | `chat/ChatSheetV2` (2) | `GuideSheet` (27), `GuideShareSheet` (4) |
| 8 | Button | button styles in `theme/premiumPanelCard.ts`; `MotionPressable` (158) and `SpringPressable` (43) under every screen's own buttons | `V2HeaderCircleButton` (3), `shops/BackToTopPill` (1) | `GuideButton` (34), `GuideRoundButton` (30), `GuideTextLink` (6) |
| 9 | Empty state | `CustomerRouteState` (25), `WithdrawMethodEmptyIllustration` (1) | `ShopListEmpty` (1), `ShopListErrorCard` (2) | `GuideEmptyState` (6) |
| 10 | Search box | `ListFilterBar` (5), `DesktopHeaderSearch` (1) | `SearchPillV2` (0: never rendered) | `GuideSearch` (7) |
| 11 | Gradient fill | `LinearGradientFill` (17), `gradientStop.ts` (1) | | `GuideGradientFill` (13), `guideStopColor.ts` (1) |
| 12 | Bottom dock | `CustomerMobileBottomNav` (12) | | `GuideDock` (1) |
| 13 | Logo tile | `BrandLogoTile` (8) | | `GuideLogoTile`, inside `GuideLogoRow` (2) |
| 14 | Service tile | | `ServiceTile` (1), `ServiceBankIcon` (1) | `GuideServiceTile` (3) |

The notes below give the drift in look and in props for each job. Sizes are in points.

**1. List row.** The old rows are style functions (`dataListCardStyle`, `dataListRowStyle` and their title and meta styles) that take the theme colours. They put every row inside one bordered card (radius 24) with a hairline above each row, 14 vertical padding, a 17/600 title and a caption-size meta line. `GuideMenuRow` is a component (`label`, `icon`, `onPress`, `badge`, `end`, `tone` of `default` or `danger`, `last`) with no card: 52 minimum height, a hairline below, a 24 icon, a 16 label and an optional 22-tall green badge pill. The v2 shop row (`ShopRowV2`, 72-tall tile row) is exported but rendered nowhere. The `ListRowV2` that #3351 names no longer exists.

**2. Section header.** Three sizes for one job. `sectionHeaderStyle(colors, overrides)` is 22/600 with a 31 line height in `#102217` (the accent green in dark mode). `SectionHeaderV2` (`title`, `subtitle`, `actionLabel`, `onAction`) is 20/700 with a 13 muted subtitle and a tinted "See all" pill. `GuideSection` (`title`, `action: { label, onPress }`, `children`) is 16 bold, with the guide's text link (14, green, arrow) as its action, and it also wraps the section body with a 12 gap. Page headers have no shared part either: old pages use the titles in `AccountPageShell` and `ProfileSubPageFrame`, and guide pages each draw their own (`SettingsHeader`, `ProfileInfoGuideHeader`, `MissingTopBar`, `QuestBand` and others under `src/screens/guide/`).

**3. Card.** The old card is a style: `premiumPanelCardStyle` has radius 24, a 1 border and the card shadow; `dataListCardStyle` has radius 24 and a translucent white fill by day. `SurfaceCard` (`children`, `style`, `testID`) has radius 16, a hairline and a soft shadow by day, no shadow at night. `IllustrationCard` is a saturated plate with no border or shadow. The guide kit has no card: guide pages draw boxes inline, and under `src/screens/guide/` `borderRadius: 16` appears 54 times, `12` 48 times and `20` 11 times. `GuideMoneyCard` (radius 20, gradient band) is the one card in the kit.

**4. Status chip.** Two tone sets with different names. `StatusPill` (`label`, `tone`, `icon`) uses `success`, `pending`, `failed`, `info` and `outline`, on a full-round 10 by 3 pill with 13 regular text. `StatusChip` (`label`, `tone`) uses `success`, `pending`, `danger`, `info` and `neutral` from `v2StatusTone`, with a 6 dot, a 24 minimum height and 13/600 text. `ProfileStatusPill`, `FeatureBetaBadge` and `GoGoPassBadge` are one-off 13-size pills. The guide kit has no status chip; guide pages define their own (`Chip` in `brand/BrandGuide.tsx`, `invite/InviteFriendsTab.tsx` and `withdraw/WithdrawGuide.tsx`, `RankChip`, `SoonTag`, `ScoreTag`). The admin kit calls this part `StatusPill`, with the tones `positive`, `warning`, `danger`, `info`, `neutral` and more.

**5. Skeleton.** `Skeleton` (`width`, `height` default 16, `radius` default 8; also `SkeletonText`, `WalletSkeleton`, `RouteLoadingSkeleton`) pulses its opacity with the React Native `Animated` API. `ShimmerBlock` (`width`, `height` required, `radius` default 8) sweeps a gradient band on Reanimated and stops while its screen is not focused. Both draw a still block under Reduce Motion. The guide kit has none; #3352 adds one only from the guide's own drawing. The admin kit's `StateBlock` loading state draws grey blocks that do not move.

**6. Tabs.** `CustomerSectionTabs` (`items` of `{ id, label, icon?, disabled? }`, `value`, `onValueChange`) is a bordered rail of radius 12 holding segments of radius 8, at least 44 tall, in caption-size 400 text. `GuideSegmented` (`options` of `{ label, value }`, `value`, `onChange`, `tone` of `white` or `onBand`) is a full-round track with 36-tall segments, 4 of touch slop above and below, and a sliding thumb (`useSlidingThumb.ts`, `guideSegmentedModel.ts`). The admin kit's `RangeToggle` already uses the guide's prop names.

**7. Sheet.** All three are React Native `Modal`s with 24 top corners. The old sheets (`CustomerLocaleRegionSheet` takes only `onClose`) show while they are mounted and have no animation; their handles are 36 by 4 and 38 by 4. `ChatSheetV2` (`visible`, `onClose`, `title` required) fades in and has a 36 by 4 handle. `GuideSheet` (`visible`, `onClose`, `onDismissed`, `title`, `centerTitle` and spacing props) slides up on a spring, dims the page by 45%, has a 36 by 5 handle and a 44 round close button, and pairs with `GuideSheetPresence` (18 importers). The admin kit names this prop `open`.

**8. Button.** The old design has no button component. `premiumPrimaryButtonStyle` (full round, at least 44 tall) and `premiumOutlineButtonStyle` (radius 16, at least 48 tall) are styles, and screens build their buttons on `MotionPressable` (158 importers) or the separate `SpringPressable` (43), which springs on the UI thread. `GuideButton` (`label`, `kind` of `main`, `outline`, `bandBig` or `bandSmall`, `icon`, `loading`, `disabled`, `count`) is full round and 52 tall (`bandSmall` 40, with touch slop to 44). `GuideRoundButton` is a 44 circle with a required `accessibilityLabel` and a `tone`. The guide's main button fill is `#00CC98`, one step from the theme and brand-shell primary `#00CC99`; that is for the token audit (#3345).

**9. Empty state.** `CustomerRouteState` is one part for six route states (`variant` of `empty`, `error`, `loading`, `offline`, `success` or `unauthenticated`), with `title`, `body`, `icon`, `action`, `secondaryAction`, `reason` and `embedded`, and its own react-intl copy. `ShopListEmpty` (`title`, `body`, `actions`, `children`) and `ShopListErrorCard` serve the v2 lists. `GuideEmptyState` (`icon`, `title`, `line`) is a 64 round icon disc over a 16 bold title and a 14 line, with no action and no loading or error state. The admin kit's `StateBlock` covers loading, empty, error and three "not yet" states with one `variant` prop.

**10. Search box.** `ListFilterBar` (`searchValue`, `onSearchChange`, `searchPlaceholder`, `filters`) is a full-round search field at least 48 tall with filter pills; `DesktopHeaderSearch` is the desktop header's pill, at least 44 tall. `GuideSearch` (`value`, `onChange`, `placeholder`) is 44 tall, full round, with a 1 line border, a 20 icon and a clear button. `SearchPillV2` is exported but rendered nowhere; its file is kept alive by `V2HeaderCircleButton`.

**11. Gradient fill.** `LinearGradientFill` takes named directions and `[offset, color]` stops; `GuideGradientFill` takes a CSS angle (default 135) and works the line out in pixels. Their stop helpers do the same job: `toSvgStop` in `gradientStop.ts` (used by v2 `serviceArt/ArtSvg.tsx`) and `splitStopColor` in `guideStopColor.ts` both split an `rgba()` stop into colour and opacity because react-native-svg drops a stop's alpha. The guide copy accepts only `rgba()` with an alpha, and the two return different keys (`stopOpacity` and `opacity`).

**12. Bottom dock.** `CustomerMobileBottomNav` hosts both docks. With `guideDock` on it returns `GuideDock` at line 428, so the old dock body below it, and `WalletRevealOverlay`, never render in the new design.

**13. Logo tile.** `BrandLogoTile` (`brand`, `source`, `tint`, `fallbackText`) is a radius-8 image or initials tile that fills its box. `GuideLogoTile` is a 96-wide pressable tile that navigates by itself; only `GuideLogoRow` uses it.

**14. Service tile.** Home's shortcuts are drawn by `ServiceTile` with `ServiceArt` and `ServiceBankIcon` (from `screens/home/HomeServiceLauncher.tsx`, when `homeServiceGrid` is on) and by `GuideServiceTile` (guide Home and All services).

## Dead candidates

### In the four folders

| File | Finding | Evidence | Confidence | Goes with |
| --- | --- | --- | --- | --- |
| `apps/app/src/components/WalletRevealOverlay.tsx` (67 lines) | **old only**: drawn only by the old dock | `git grep -n -w WalletRevealOverlay f6cbbda94 -- apps` finds one importer, `src/components/CustomerMobileBottomNav.tsx` (import at line 48, render at line 574), and one test, `src/__tests__/wallet-reveal.render.test.tsx`. Line 428 of the same file, `if (isDesignMixOn("guideDock")) { return (<GuideDock ... />); }`, returns before line 574 at every width. | high | the `guideDock` piece's old code (#3351), with its render test |
| `apps/admin/src/components/ui/dropdown/Dropdown.tsx` (47) and `dropdown/DropdownItem.tsx` (46) | **old only**: classic frame | Importers: `components/header/NotificationDropdown.tsx` and `components/header/UserDropdown.tsx` only, reached through `layout/AppHeader.tsx`, which `app/(admin)/layout.tsx` renders only when `isAdminDesignMixOn("frame")` is false (line 33). The new top bar has no alerts bell (owner pick A, 25 Oct) and its own `redesign/frame/FrameProfileMenu.tsx`. Live in production until the frame switches. | high | #4392 |

Not candidates: `BirthDateField.types.ts` holds only types (two type-only importers, the web and native `BirthDateField`). `components/gradientStop.ts` and `components/shop/useShopCouponEngagement.ts` sit in the old folder but only the new design uses them (v2 `ArtSvg.tsx` and the v2 shop page).

### Exports nothing uses, inside live files

Each name below is exported, imported by no file, tests included, and not referenced in its own file except where it is declared. Search: `git grep -n -w <name> f6cbbda94 -- apps packages scripts`.

| File | Unused exports | What the search finds besides the declaration |
| --- | --- | --- |
| `components/AccountPageShell.tsx` | `CashbackSummaryBreakdown` | comments, an `apps/app/docs/i18n-phase1-plan.md` note calling it dead, a test asserting it is absent, and `src/__tests__/withdraw-block-risk-thai.test.ts:35`, which uses the declaration line as a text marker (update that test when deleting) |
| `components/bottomNavScrollCollapse.ts` | `resetBottomNavCollapseForTests` | nothing |
| `components/goLinkNavTab.tsx` | `isGoLinkComingSoonTab` | nothing |
| `components/v2/shops/BrandCardV2.tsx` | `ShopRowV2`, `shopRowV2HeightFor`, `SHOP_FEATURE_CARD_HEIGHT` | comments only |
| `components/v2/shops/SearchPillV2.tsx` | `SearchPillV2`, `ShopsV2PinnedHeader`, `shopsV2HeaderHeight` | comments, the module path in three `V2HeaderCircleButton` imports, and the file path in `src/__tests__/mobile-input-box-parity.test.ts` (update it when deleting) |
| `components/v2/shops/ShopListStates.tsx` | `ShopListLoadingState`, `ShopListResourceState`, `ShopRevealView` | nothing |
| `components/v2/shops/shopListV2Model.ts` | `availableShopFilters`, `categoryCountLabel`, `countCouponsByBrand`, `filterShops`, `pruneShopFilters`, `savedCountLabel`, `SHOP_FILTER_LABELS`, `shopCountSummaryLabel`, `shopSortLabel` | nothing |

### Old phone design only, still drawn on desktop

Not dead. With every piece on, only desktop widths reach these, so deleting a piece's old phone branch leaves them desktop-only.

| File | Pieces whose old phone branch uses it | Through |
| --- | --- | --- |
| `components/AppearanceSection.tsx`, `HapticsSection.tsx`, `LanguageRegionSection.tsx`, `LineAppIcon.tsx` | `guideAccountSettings` | `screens/CustomerAccountSettingsScreen.tsx` |
| `components/CustomerFaqAccordion.tsx` | `guideFaqs`, `guideInvite`, `guideMissing` | `CustomerFaqsScreen.tsx`, `CustomerReferralScreen.tsx`, `CustomerMissingOrdersScreen.tsx` |
| `components/FavoriteBrandsHero.tsx` | `guideSaved` | `screens/CustomerFavoriteBrandsScreen.tsx` |
| `components/SocialBrandIcons.tsx` | `guideInvite` | `screens/CustomerReferralScreen.tsx` |
| `components/SponsoredMissionCard.tsx`, `SponsoredMissionsSection.tsx` | `guideQuest` | `screens/CustomerQuestScreen.tsx` |

Two more old files are desktop-only in both designs and are not design-mix work: `CustomerLineOfficialFab.tsx` and `TabletFrame.tsx`.

### Found outside the four folders

The same walk over the rest of `apps/app` found these. They are outside this inventory's scope and are listed as input for #3351.

| File | Finding | Evidence | Confidence |
| --- | --- | --- | --- |
| `src/screens/home/HomeV2QuestBadge.tsx` (183 lines) | **neither** design draws it | Only importer: `src/screens/home/MobileTabletHomeHeader.tsx`. Line 95 draws `HomeBankHeaderTop` when `homeBankHeader` is on; the badge is in the other branch, at line 124, behind `homeQuestBadge`. Every piece on draws the bank header, every piece off draws the search button. Test: `home-v2-quest-badge.render.test.tsx`. | high |
| `src/screens/search/SearchResultsSections.tsx`, `SearchScreenHeader.tsx`, `SearchSuggestionsGrid.tsx`, `SearchTrendingBrands.tsx`, `searchHeaderTopPadding.ts` (422 lines) | **old only** (`guideSearch`) | Only importer: `src/screens/CustomerSearchScreen.tsx` (the padding helper through `SearchScreenHeader.tsx`). They render after `if (isDesignMixOn("guideSearch")) { return (<SearchGuideData ... />); }` at line 255, which has no width check. `SearchRecentChips.tsx` stays: the desktop Home search popover uses it. | high |
| `src/screens/discovery/ProductDiscoveryMobileFilters.tsx` (90) | **old only** (`guideDiscover`) | Only importer: `CustomerProductDiscoveryScreen.tsx`, which draws it on phones (line 242) in the body that `if (discoverGuide) return <DiscoverGuide ... />` (line 340) replaces; `discoverGuide` is `!homeLayout.isDesktop && isDesignMixOn("guideDiscover")` (line 85). | high |
| `src/screens/home/BottomNavIcon.tsx` (18) | no importer | `git grep -n -w BottomNavIcon f6cbbda94 -- apps` finds this file, comments in two tests, and a local `function BottomNavIcon` at `src/components/CustomerMobileBottomNav.tsx:846`, which is the one in use. One test keeps the file alive: `home-design-parity.test.ts:526` expects the Home sources to contain `BottomNavIcon`, and `src/test-support/homeSource.ts` reads every file in `src/screens/home/`. Update that test when deleting. | high |
| `src/screens/home/MyCashbackSetupNudgeBanner.tsx` (134) and `src/account/mycashbackSetupNudgeStorage.ts` (29) | no importer; the storage module is used only by the banner and its own test | `src/__tests__/home-primary-cta.test.ts:108-109` asserts that the Home header and the router do not contain `MyCashbackSetupNudgeBanner`. | high |
| `src/screens/home/CustomerMobileBottomNav.tsx` (6) | a one-line re-export kept for tests | Only `bottom-nav-unify.test.ts`, `feature-hide-flags.test.ts` and `remaining-customer-route-parity.test.ts` import or read it. | medium: the tests pin it on purpose |
| `src/screens/v2/auth/AuthEmailStepV2.tsx`, `AuthOtpStepV2.tsx`, `AuthPhoneStepV2.tsx`, `AuthConsentRowsV2.tsx`, `AuthCountrySheetV2.tsx`, `AuthLegalNoticeV2.tsx`, `OtpCountdownRing.tsx`, `otpCountdown.ts` (1,855 lines) | unrouted: the v2 sign-in steps | No route reaches them at run time. The three step screens have no run-time importer, and `src/__tests__/mobile-input-box-parity.test.ts` reads them as text; the other five are used at run time only by those steps. Their types are live, so they move first: `authV2ViewModel.ts` in the same folder holds only types (like `BirthDateField.types.ts`), imports the three steps' Props types, and is imported for its types by the live `screens/guide/signin/SignInGuide.tsx`, `screens/guide/signin/SignInWelcomeBack.tsx` and `screens/v2/auth/AuthBannersV2.tsx`; `SignInGuide.tsx` and `SignInCountrySheet.tsx` also use the `AuthV2Country` type from `AuthCountrySheetV2.tsx`. Deleting the eight files before moving those types fails the typecheck. The rest of the folder stays (`authV2ViewModel.ts` for its types, `AuthBannersV2.tsx`, `AuthPrimaryButtonV2.tsx`, `authV2Parts.tsx`, `youreInLatch.ts`). | high, once the types move |

## brand-shell users

`packages/brand-shell` exports `tokens.ts`, `theme.ts`, `themeCookie.ts`, `navigation.ts`, `destinations.ts`, `socialIcons.ts` and, from `index.ts`, `createBrandShell` and `brandShellDefinitions`. `apps/admin` does not import it and does not list it in `package.json`. `apps/admin-native`, which #3343 named as its only true run-time user, is no longer on `main`.

### `apps/app` at run time

All five files are reached from the root layout (`apps/app/app/_layout.tsx`), so brand-shell code is on every screen.

| File | What it reads from brand-shell | Module |
| --- | --- | --- |
| `src/design/webDesignParity.ts` | `createBrandShell` (its header items and footer drive the desktop chrome), `resolveBrandShellOrigins`, `brandLocaleRegion`, `LEARN_CENTER_ARTICLE_ORIGIN`, `LEARN_CENTER_PUBLIC_HREF` | index, destinations, navigation |
| `src/components/CustomerDesktopFooter.tsx` | `brandSocialIconPaths` | socialIcons |
| `src/theme/resolveTheme.ts` | `resolveTheme` | theme |
| `src/theme/themePreference.ts` | re-exports `DEFAULT_THEME_PREFERENCE` and `parseThemePreference`, which `src/theme/ThemeProvider.tsx` and `src/theme/themePreferenceStorage.ts` use | theme |
| `src/theme/themePreferenceStorage.ts` | `buildThemePreferenceCookie`, `readThemePreferenceFromDocumentCookie`, `THEME_PREFERENCE_COOKIE_NAME` | themeCookie, theme |

`webDesignParity.ts` also re-exports 20 brand-shell values "while consumers migrate", among them seven of the eight token exports (all but `brandWindowLayout`). No run-time file imports any of them from it; one test (`desktop-footer-unification.test.ts`) imports three navigation values through it. So the app never reads brand-shell's colours, spacing, type, radii or breakpoints: `theme/colorPalettes.ts` re-types the hex values and `brand-palette-equality.test.ts` keeps the two equal. That is the gap #3347 closes.

### `apps/app` in tests only

| Test file | How |
| --- | --- |
| `src/__tests__/brand-palette-equality.test.ts` | imports `getBrandColorsForTheme` to keep `theme/colorPalettes.ts` equal to brand-shell |
| `src/__tests__/desktop-footer-unification.test.ts` | imports `createBrandShell`, and `brandFooterDefinition`, `brandHeaderNavItems` and `brandSocialLinks` through `webDesignParity.ts` |
| `src/__tests__/guide-webview-url-policy.test.ts` | imports `LEARN_CENTER_ARTICLE_ORIGIN` |
| `src/__tests__/home-design-parity.test.ts` | imports `brandLocaleRegion` |
| `src/__tests__/web-metadata-content.test.ts` | imports `LEARN_CENTER_PUBLIC_HREF` and reads `packages/brand-shell/src/destinations.ts` as text |
| `src/__tests__/phase-1-channels.test.ts` | reads `packages/brand-shell/src/navigation.ts` as text |

### Per module

| Module | Read at run time by `apps/app` | Read by tests only | Used by no app file |
| --- | --- | --- | --- |
| `tokens.ts` | nothing: `createBrandShell` returns `assets` and `tokens`, but the app reads only its `headerNavItems` and `footer` | nothing | all 8 exports (7 re-exported by `webDesignParity.ts`, imported from it by nothing) |
| `theme.ts` | `resolveTheme`, `DEFAULT_THEME_PREFERENCE`, `parseThemePreference`, `THEME_PREFERENCE_COOKIE_NAME` | `getBrandColorsForTheme` | `THEME_PREFERENCE_COOKIE_MAX_AGE_SECONDS` (used inside brand-shell) |
| `themeCookie.ts` | `buildThemePreferenceCookie`, `readThemePreferenceFromDocumentCookie` | nothing | `readThemePreferenceFromCookieHeader` |
| `navigation.ts` | `brandLocaleRegion`; the header items and footer through `createBrandShell` | `brandFooterDefinition`, `brandHeaderNavItems`, `brandSocialLinks`; the file's text | none |
| `destinations.ts` | `LEARN_CENTER_ARTICLE_ORIGIN`, `LEARN_CENTER_PUBLIC_HREF`, `resolveBrandShellOrigins` (and, inside brand-shell, the links in the header and footer) | the file's text | `brandEnvironmentOrigins`, `getBrandDestinationDefinition`, `getCustomerDestinationPath`, `resolveBrandDestination`, `resolveBrandSearchHref` (re-exported by `webDesignParity.ts`, imported from it by nothing) |
| `socialIcons.ts` | `brandSocialIconPaths` | nothing | none |
| `index.ts` | `createBrandShell` | `createBrandShell` | `brandShellDefinitions` |

Types are left out of this table.

## Old admin `components/ui` to the redesign kit

The admin redesign kit is `apps/admin/src/redesign/ui/` (32 components and `statusTones.ts`; import each by path), with `redesign/PageHeader.tsx` and the frame in `redesign/frame/` (see the [delivery guideline](../design/admin-redesign/v2/README.md)). "Retire tickets" lists the tickets whose route list includes a route that reaches the old file. A file can go only when nothing else reaches it, so the last column is what blocks deletion even after those tickets merge.

| Old file | Kit part | Drift | Retire tickets | Also reached from |
| --- | --- | --- | --- | --- |
| `CopyButton.tsx` | `CopyButton` and `IdCopy` in `IdCopy.tsx` | Old: optional visible `label`, a toast "Copied: ..." through react-hot-toast. Kit: `label` is the required accessible name; the icon becomes a tick for 1.5 s and "Copied" is announced. | #4381, #4382, #4383, #4384, #4386, #4387, #4388 | `/brands/[id]`, `/quest/[questId]/edit`; redesign `member/MemberReferralsPage.tsx`, through the classic `components/referral/ReferralReceiptPanel.tsx` |
| `StatusTag.tsx` | `StatusPill` | Old: the caller passes colour classes. Kit: a `status` name, or `tone` plus `label`, from `statusTones.ts`. | #4381, #4383, #4387, #4389 | none |
| `badge/Badge.tsx` | `StatusPill` | Old: `variant` light or solid, `color` primary, success, error, warning, info, light or dark on the indigo `brand-*` classes, `size`, start and end icons. Kit: `ggc` tokens, no solid look, a `dot` instead of icons. | #4382, #4383, #4384, #4385, #4387, #4388, #4389, #4390 | `/brands/[id]`, `/brands/brand/[brandId]/[country]`, `/quest/[questId]/edit` |
| `button/Button.tsx` | `Button` | `outline` becomes `secondary`; icons become `FrameIconName` strings instead of elements; 44 tall (36 from `lg`) becomes 36 (D1). | #4381, #4382, #4383, #4384, #4386, #4387, #4389, #4392 | `/brands/[id]` |
| `button/PrimaryButton.tsx` | `Button`: `primary` for its `blue` look, `secondary` for its white default | "Primary" named the size (44, 36 from `lg`), not the emphasis. | #4382, #4383, #4384, #4386, #4387 | `/brands/[id]` |
| `button/SecondaryButton.tsx` | `Button variant="secondary"` (`size` `sm` or `header`) | The same three looks as `PrimaryButton` with tighter padding. | #4381, #4382, #4383, #4384, #4387, #4389 | `/brands/[id]`, `/conversion/test-orders` |
| `button/TextButton.tsx` | `Button variant="text"` (`textStrong` for "+ Add email") | A 36-tall text link; the kit's text looks have no height. | #4387 only | none |
| `button/SupportButton.tsx` | `ButtonLink variant="secondary" size="sm"`; the `DataTable` pager for Previous and Next | 36 tall, 28 from `lg`; the kit is 36 at every width. | #4381, #4382, #4383, #4384, #4385, #4386, #4387, #4388, #4389 | `/brands/[id]`, `/quest/[questId]/edit` |
| `button/SearchBar.tsx` | the `FilterBar` search box, or `FormField` | An unlabelled 36-tall input; the kit requires a label (`searchLabel`). | #4382, #4383, #4384, #4386, #4387, #4388 | `/quest/[questId]/edit` |
| `button/SortByDropdown.tsx` | the `FilterBar` selects, or `FormField as="select"` | A bare `<select>`; the kit's selects are labelled. | #4382, #4383, #4384, #4387, #4388 | `/quest/[questId]/edit` |
| `control/Control.tsx` | `Button`, `ButtonLink`, `IconButton`, `FormField` | `role` (primary, secondary, danger, ghost) becomes `variant`; sizes `L` and `S` become `md`, `header` and `sm`, all 36 tall. | #4382, #4383, #4384, #4386, #4387, #4388, #4390 | `/brands/[id]`, `/brands/brand/[brandId]/[country]`, `/quest/[questId]/edit`; redesign `brands/brandPage/BrandInfoSection.tsx`, which imports two helpers and a type from the classic `components/brand/BrandInfoCard.tsx`, the file that imports `Control` |
| `control/controlTokens.ts` | `buttonClasses()` in `Button.tsx` and the `ggc` tokens (pinned by `kitTokens.test.ts`) | Its values come from `apps/admin/scripts/control-system.mjs`, which the `lint:control-system` gate also reads, so the gate's rule file outlives this module. | as `Control.tsx` | as `Control.tsx` |
| `dropdown/Dropdown.tsx`, `dropdown/DropdownItem.tsx` | `redesign/frame/FrameProfileMenu.tsx` (frame code, not a kit part) | The classic header's user and notification menus; the new top bar has no alerts bell. | #4392 | `app/not-found.tsx`, only with `errors` on and `frame` off: its `redesign/errors/NotFoundRoute.tsx` renders the admin layout |
| `modal/index.tsx` | `ConfirmDialog` for a confirmation; `DetailPanel` for a record beside its list | `isOpen` becomes `open`; one generic box becomes parts with a purpose; the kit has no generic modal. | #4381, #4382, #4383, #4384, #4386, #4387, #4388, #4389 | `/quest/[questId]/edit`; redesign `member/MemberReferralsPage.tsx` imported it directly until #5457 (4 Nov) |
| `table/index.tsx` | `DataTable` with `TextCell`, `DateTimeCell`, `MemberCell` | Thin `<table>` wrappers become one part with columns, a pager and row states. | #4382, #4383, #4385, #4388 | `/quest/[questId]/edit` |
| `table/RowActionsMenu.tsx` | none yet | The kit's `IconButton` draws "More actions", but no menu opens (`redesign/member/MemberHub.tsx`, line 463). The kit needs a menu part before this can go. | #4381, #4382, #4383, #4384, #4386, #4387, #4388, #4389 | `/brands/[id]`, `/quest/[questId]/edit` |

What this means for the retire tickets:

- Only `button/TextButton.tsx` (#4387) and the two dropdown files (#4392) belong to a single ticket. Every other part is shared by several sections, so it can go only with the last of them; #4392, which runs last, is the natural place for the final sweep of `components/ui/`.
- Two redesign files keep old parts alive with every piece on. `redesign/member/MemberReferralsPage.tsx` (#4387) imports the old `Modal` and renders the classic `ReferralReceiptPanel.tsx`, which uses the old `CopyButton`. Since #5457 (4 Nov) the page draws the receipt in the kit Dialog and imports no old `Modal`; the classic body and its `CopyButton` stay until #5468 redraws it, since #4387 leaves components still used elsewhere in place. `redesign/brands/brandPage/BrandInfoSection.tsx` (#4383) imports two helpers (`brandInfoDraft`, `changedBrandInfo`) and the `BrandInfoDraft` type from the classic `components/brand/BrandInfoCard.tsx`, which imports the old `Control` (and through it `controlTokens.ts`); those three move before the card can go. `redesign/errors/NotFoundRoute.tsx` renders the admin layout, so `app/not-found.tsx` shows the classic header's dropdowns only with `errors` on and `frame` off.
- These routes reach old parts but are in no retire ticket's route list, so the "knip clean" criterion would fail without them:

| Route file | Today | Old parts it reaches | Suggested ticket |
| --- | --- | --- | --- |
| `app/(admin)/(others-pages)/brands/[id]/page.tsx` | switches on `brands` to `redesign/brands/programPage/ProgramPage.tsx` | `CopyButton`, `Badge`, `Button`, `PrimaryButton`, `SecondaryButton`, `SupportButton`, `Control`, `controlTokens`, `RowActionsMenu` | #4383 |
| `app/(admin)/(others-pages)/brands/brand/[brandId]/[country]/page.tsx` | switches on `brands` to `redesign/brands/brandPage/BrandPage.tsx` | `Badge`, `Control`, `controlTokens` | #4383 |
| `app/(admin)/(others-pages)/quest/[questId]/edit/page.tsx` | no switch; renders the classic `QuestPageClient` | `CopyButton`, `Badge`, `SearchBar`, `SortByDropdown`, `SupportButton`, `Control`, `controlTokens`, `Modal`, `RowActionsMenu`, `table` | #4388 |
| `app/(admin)/(others-pages)/conversion/test-orders/page.tsx` | no switch | `SecondaryButton` | #4381 |
| `app/not-found.tsx` | switches on `errors` to `redesign/errors/NotFoundRoute.tsx` | `Dropdown`, `DropdownItem`, only with `errors` on and `frame` off (through the admin layout) | #4392 |

## Proposed shared names

For #3343's Phase 2 (#3351, #3352), to be posted on #3343 for agreement. Proposed rules:

1. **One name per job across the customer app and the admin.** Where the admin redesign kit already has the part, its name wins: the owner approved that kit (#4393), and #3343 closed its own admin phases as duplicates of it.
2. **Drop the `Guide` prefix and the `V2` suffix** when #3351 renames the surviving parts (its step 4). The guide kit keeps its names until then.
3. **Props.** `variant` for the look (not `kind`), `size`, `disabled`, `loading`; `open` and `onClose` for anything that covers the page; `label` is the accessible name of an icon-only control and is required; visible text is `children`; `tone` names a status family. Event props stay platform-native: `onPress` in the app, `onClick` in the admin.
4. **Status tones:** `positive`, `warning`, `danger`, `info`, `neutral` (the admin kit's core five). The app's `success`, `pending`, `failed` and `outline` map onto them.

| Job | Shared name | Customer app part today | Admin kit part today | Note |
| --- | --- | --- | --- | --- |
| Action button | `Button` | `GuideButton` | `Button`, `ButtonLink` | `kind` `main` and `outline` become `variant` `primary` and `secondary`; `bandBig` and `bandSmall` stay app-only variants |
| Icon-only button | `IconButton` | `GuideRoundButton` | `IconButton` | `accessibilityLabel` becomes `label` |
| Text link | `TextLink` | `GuideTextLink` | `Button variant="text"` | |
| Text | `Text` | `GText`, `Text` in `theme/AppText.tsx` | none (type classes) | app only |
| Status pill | `StatusPill` | `StatusPill` (old), `StatusChip` (v2) | `StatusPill` | tones as rule 4 |
| Section header | `SectionHeader` | `GuideSection` | `PageHeader` (page), `DetailPanelSection` (panel) | |
| List row | `ListRow` | `GuideMenuRow` | none (rows live in `DataTable` and `KeyValueList`) | app only for now |
| Card | `Card` | `SurfaceCard` (v2) | none | the guide has no card drawing yet |
| Sheet | `Sheet` | `GuideSheet` | `DetailPanel` (side panel) | `visible` becomes `open` |
| Confirmation | `ConfirmDialog` | none (old screens use React Native `Modal`) | `ConfirmDialog` | |
| Loading, empty and error state | `StateBlock` | `GuideEmptyState`, `CustomerRouteState` | `StateBlock` | one `variant` prop |
| Skeleton | `Skeleton` | `Skeleton` (old), `ShimmerBlock` (v2) | `StateBlock variant="loading"` | the guide has none yet (#3352) |
| Segmented control | `SegmentedControl` | `GuideSegmented` | `RangeToggle` | both already use `options`, `value`, `onChange` |
| Search field | `SearchField` | `GuideSearch` | the `FilterBar` search box | |
| Switch | `Switch` | `GuideSwitch` | none | |
| Copy button | `CopyButton` | `GuideCopyPill` | `CopyButton` in `IdCopy.tsx` | |
| Notice | `Notice` | `PaidOnlyWithdrawNotice`, `AmountStillOwedNotice` | `Notice` | |
| Toast | `Toast` | `ToastProvider` (`components/Toast.tsx`) and `useToast` (`hooks/useToast.ts`) | `Toast` | |
