# Design token drift audit

This page counts the design values that the customer app (`apps/app`) and the admin (`apps/admin`) write as literals instead of tokens: colours, font sizes, line heights, spacing and corner radius. It is the baseline for the token metrics of the shared-components epic #3343 and the starting point for the CI ratchet in #3357. It only counts; no screen was changed to get these numbers.

Every number on this page comes from one commit of `main`, `ac7869220`, counted by [`scripts/design-tokens/audit.mjs`](../../scripts/design-tokens/audit.mjs) with the token files and the allow-list in [`scripts/design-tokens/policy.json`](../../scripts/design-tokens/policy.json). The comparison tables read the token files at the same commit. Counts are occurrences, not lines. The page was revised after review on 1 Nov 2026; [What changed in review](#what-changed-in-review) lists the changes and the numbers they moved.

## Summary

| Measure | Customer app | Admin |
| --- | ---: | ---: |
| Files scanned | 1,257 | 846 |
| Hard-coded colours outside token files | 1,001 | 140 |
| Of those, allowed by the proposed allow-list | 83 | 55 |
| Of those, marked with a `design-ok:` comment | 0 | 26 |
| Of those, already blocked by the admin design-set check | 0 | 0 |
| Of those, not covered by any check | 918 (147 files) | 59 (17 files) |
| Literal font sizes outside token files | 1,036 | 82 |
| Of those, already blocked by the admin design-set check | 0 | 68 |
| Of those, not covered by any check (after the allow-list) | 1,036 | 2 |
| Literal line heights, not covered by any check | 665 | 5 |
| Literal spacing, not covered by any check | 2,238 | 40 |
| Literal corner radius, not covered by any check | 453 | 16 |
| **All categories, not covered by any check** | **5,310** | **122** |

- **Raw colours outside token files, the #3343 metric:** 918 in the customer app and 59 in the admin once the proposed allow-list is applied; 1,001 and 114 without it. The admin's other 26 colours carry a `design-ok:` comment, so they are not drift either way.
- **The app theme does not drift from brand-shell.** All 18 shared colour keys are equal in light and in dark, as `apps/app/src/__tests__/brand-palette-equality.test.ts` checks. The drift sits in screens and components that type a hex value instead of reading the theme, and in local palettes: `src/design/webDesignParity.ts` alone holds 140 of the 918.
- **The other token sets do drift from brand-shell.** The design guide's button green is `#00CC98` where brand-shell has `#00CC99`. The guide and the admin redesign share a darker, greener ink (`#1F2421` against `#3B3B3B`). The old admin is built on an indigo brand ramp (`#465FFF`) and shares only white with brand-shell.
- **What the admin checks already stop.** The design-set check blocks the admin's 68 literal text sizes (`text-[10px]`, `text-[11px]` and four more), all of them already in its baseline, and no literal colour. Every other literal colour, spacing and radius in the admin passes every check today, including `border-[#C9D8F5]` on the redesign dashboard. The 26 colours with a `design-ok:` comment are all in `src/redesign`.
- **Most literal font sizes already sit on a scale.** 921 of the customer app's 1,036 literal font sizes equal a step of the app theme (13, 15, 17, 22, 28, 34, 44, 56), so most of that drift is a value typed by hand rather than a value off the scale. 18 match none of the four scales in [Text sizes](#text-sizes).

## How the numbers were made

| Item | Value |
| --- | --- |
| Commit | `ac7869220c103f2dd5485ecc0d90f9b6b30dce08` on `main` ("feat(api): Optimise catalogue auto-return with a link probe (#3112) (#5010)"), committed 1 Nov 2026 05:01 UTC |
| Command | `node scripts/design-tokens/audit.mjs --commit ac7869220c103f2dd5485ecc0d90f9b6b30dce08` (Markdown, as below) and the same with `--json -` (the full report, every value and every file) |
| Parser | The TypeScript compiler API from the root `typescript` dev dependency (6.0), so comments, regular expressions and JSX text never count and every line number is exact. In CSS, comments and `@theme` blocks are skipped and `@apply` class lists are read |
| Files | Customer app: everything under `apps/app/src` and `apps/app/app`. Admin: everything under `apps/admin/src`. The folders are walked, so a new file is scanned without anyone listing it. Tests, `__tests__`, `__mocks__`, `test-support` and `.d.ts` files are skipped |
| Token files, not counted | Named one by one in `policy.json`, which takes exact paths only: in `apps/app/src/theme/`, `tokens.ts`, `colorPalettes.ts`, `v2Tokens.ts`, `motion.ts`, `elevation.ts`, `serviceColors.ts` and `themeSurfaces.ts`; `apps/app/src/design/guide/guideTokens.ts`; `apps/app/src/design/designMixType.ts`; `apps/admin/src/lib/adminMuiTheme.ts`; `apps/admin/src/lib/adminDesignSet.ts`; `apps/admin/src/components/ui/control/controlTokens.ts`; and the `@theme` blocks of `apps/admin/src/app/globals.css`. The other files in `src/theme/` are style helpers and count. `packages/brand-shell` is the token source and is not scanned |

### What counts

| Category | Counted | Not counted |
| --- | --- | --- |
| Colour | `#rgb`, `#rgba`, `#rrggbb` and `#rrggbbaa`, and `rgb()`, `rgba()`, `hsl()` and `hsla()` with literal numbers, also with Tailwind's underscores (`bg-[rgb(0_0_0/0.5)]`), anywhere in a string, a template literal or CSS | Named colours such as `white`; Tailwind palette classes such as `bg-blue-500`; outside a style value, a three- or four-character value made only of mixed digits (`#2465`, an issue number) or only of mixed letters (`#add`, a word or a link), while `#000`, `#fff` and `#0af` count anywhere; a value that runs into a dot (`#0af.svg`); a `url(#id)` reference. Since #3357 a short value made only of digits or letters counts in a style value: a Tailwind arbitrary value whose bracket follows a utility name and closes (`bg-[#abc]`, `[color:#abc]`, not the text of a Markdown link such as `[#2465]`), a CSS colour declaration in CSS or in a string with a `;` or a `{` (`color: #eef;`, not the selector `#add {` or the prose "a color: see #123"), or a colour's value that reads as a style value rather than prose: the value of a property, attribute, variable, parameter, class field or assignment whose name ends in a colour word, or in a colour word and the name of a set of them (`fill="#cab"`, `borderColor: "#fed"`, `colors={["#abc"]}`, `const accent = "#abc"`, `BGColor`, `TONE`, `statusColorMap`, `COLORS_BY_STATUS`, `color: on && "#abc"`, a template given to `border`, but not `autofill`, `prefill` or `colorScheme`), an entry of an object kept under such a name (`palette = { primary: "#abc" }`), an argument of a colour helper or constructor (`pickThemed(colors, "#eef", …)`, `withAlpha("#123", 0.5)`, `new Color("#abc")`), or the result of a function with a colour word in its name (`tintFor = () => "#fed"`); "Gradient #123 failed" under the name `gradient` is prose and does not count. None of these changed a count at `2f0a3a4f7` |
| Font size | A number or length given to `fontSize` (style objects, `sx`, chart options, JSX attributes such as SVG `fontSize={12}`), `font-size:` in a string or CSS, and Tailwind `text-[13px]` | A value read from a token, a variable or a constant |
| Line height | The same for `lineHeight`, `line-height:` and Tailwind `leading-[18px]` | As above |
| Spacing | The same for `padding*`, `margin*`, `gap`, `rowGap` and `columnGap`, and Tailwind `p-[..]`, `m-[..]`, `gap-[..]` and `space-x-[..]`, also inside a CSS `@apply` | Zero; percentages such as `50%` or `-3.25%`; MUI shorthand keys (`p`, `mt`), whose numbers are theme steps; Tailwind scale classes such as `p-4`; arbitrary widths, heights and positions |
| Radius | The same for `borderRadius` and its corner forms, `border-radius:` and Tailwind `rounded-[..]`, also inside a CSS `@apply` | Zero; percentages; SVG `rx` |

A number reached through a conditional, a fallback or `&&` (`compact ? 13 : 15`, `size ?? 14`, `compact && 8`) counts once per number.

### One status per finding

Each finding gets the first status that applies.

| Status | Meaning |
| --- | --- |
| Token file | The file is a token file, listed above. Not counted as found or as drift |
| design-ok | A `design-ok:` comment sits on the line or within the five lines above it. This is the rule and the window of the admin design-set check, honoured in both apps |
| Allowed | A rule in `policy.json` matches it. Every rule names both the files and the values it is for; see [Allow-list proposal](#allow-list-proposal) |
| Design-set check | Admin only: [`check-design-set.mjs`](../../apps/admin/scripts/check-design-set.mjs) already fails a new one. The script reads each file through the check's own `designSetChunks` (comment masking, chunk extraction, judging and the `design-ok:` window), imported from `design-set.mjs` since #3357; before that it kept copies. So a class the check cannot see, such as one after `https://` on the same line, counts as not covered. At this commit the check's baseline holds exactly these 68 text sizes and no literal colour |
| Not covered | No check stopped a new one before #3357. The ratchet now pins these; see [The ratchet in CI](#the-ratchet-in-ci) |

"Drift" in the tables below is the design-set check plus not covered.

### Known limits

- A number kept in a constant and used by name (`const SIZE = 14`, then `fontSize: SIZE`) is not counted, because nothing marks the constant as a font size. Colours do not have this gap: a colour counts wherever its string is written.
- The only CSS file is `apps/admin/src/app/globals.css`. Outside its `@theme` blocks it holds 9 colours, 1 font size and 2 radii: the flatpickr date picker overrides, a custom scrollbar, a `.task` card, the native dialog backdrop, and two `@apply` lines (`text-[10px]` in the ApexCharts tooltip title and `rounded-[40px]` on a carousel's dots). Since this count, #4358 added a `.dark` rule that sets tokens.json's dark value for every colour and shadow (44 colour literals, 3 of them inside shadows, and a 45th, the scrim, from #5729). `ggcTokens.css.test.ts` pins that rule to tokens.json both ways, so these are token definitions, not drift. Since #3357 the script skips a custom property (`--name: value`) set directly in a rule spelled `:root` or `.dark`, as it skips `@theme`. Every other declaration in such a rule still counts, and so does a custom property in any other rule (`.dark .x`, a rule nested inside, `html`).
- The parser is the root `typescript` dev dependency, TypeScript 6, which has the compiler API that TypeScript 7 does not. If the root moves to TypeScript 7, the script needs another parser.
- The script imports `bareClass`, `designSetChunks` and `isSuppressed` from [`apps/admin/scripts/design-set.mjs`](../../apps/admin/scripts/design-set.mjs). A change to those exports has to keep this script working; the admin `lint:ci` runs the script against both apps' baselines, so a break, or a change in what either app's findings are, fails there.

## Counts

The tables in this section are the script's own output at `ac7869220`, unedited apart from heading levels.

### Totals outside token files

| App | Category | Found | design-ok | Allowed | Design-set check | Not covered | Drift | Files with drift |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| admin | Colour | 140 | 26 | 55 | 0 | 59 | 59 | 17 |
| admin | Font size | 82 | 0 | 12 | 68 | 2 | 70 | 27 |
| admin | Line height | 5 | 0 | 0 | 0 | 5 | 5 | 4 |
| admin | Spacing | 42 | 2 | 0 | 0 | 40 | 40 | 22 |
| admin | Radius | 19 | 0 | 3 | 0 | 16 | 16 | 10 |
| app | Colour | 1001 | 0 | 83 | 0 | 918 | 918 | 147 |
| app | Font size | 1036 | 0 | 0 | 0 | 1036 | 1036 | 190 |
| app | Line height | 665 | 0 | 0 | 0 | 665 | 665 | 156 |
| app | Spacing | 2238 | 0 | 0 | 0 | 2238 | 2238 | 238 |
| app | Radius | 453 | 0 | 0 | 0 | 453 | 453 | 147 |

- admin: 846 files scanned; 33 more values sit in token files and are not counted.
- app: 1257 files scanned; 301 more values sit in token files and are not counted.

### Drift by folder

Drift is design-set check plus not covered.

| App | Folder | Colour | Font size | Line height | Spacing | Radius | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| admin | `src/components` | 25 | 62 | 0 | 11 | 10 | 108 |
| admin | `src/lib` | 21 | 0 | 2 | 8 | 0 | 31 |
| admin | `src/redesign` | 4 | 0 | 1 | 19 | 4 | 28 |
| admin | `src/app` | 9 | 6 | 0 | 2 | 2 | 19 |
| admin | `src/layout` | 0 | 2 | 2 | 0 | 0 | 4 |
| app | `src/screens` | 358 | 683 | 451 | 1798 | 340 | 3630 |
| app | `src/components` | 271 | 278 | 173 | 311 | 82 | 1115 |
| app | `src/design` | 162 | 3 | 2 | 56 | 13 | 236 |
| app | `src/spend` | 47 | 10 | 6 | 12 | 7 | 82 |
| app | `src/legal` | 5 | 21 | 16 | 17 | 2 | 61 |
| app | `src/howItWorks` | 0 | 1 | 1 | 28 | 5 | 35 |
| app | `src/account` | 21 | 0 | 0 | 0 | 0 | 21 |
| app | `src/theme` | 13 | 2 | 1 | 2 | 2 | 20 |
| app | `src/widgets` | 12 | 6 | 0 | 0 | 0 | 18 |
| app | `app/dev` | 0 | 7 | 1 | 8 | 1 | 17 |
| app | `src/referral` | 2 | 5 | 2 | 3 | 1 | 13 |
| app | `src/ads` | 4 | 3 | 2 | 2 | 0 | 11 |
| app | `src/billing` | 7 | 2 | 1 | 1 | 0 | 11 |
| app | `app` | 0 | 5 | 4 | 0 | 0 | 9 |
| app | `src/webmcp` | 1 | 5 | 1 | 0 | 0 | 7 |
| app | `src/api` | 6 | 0 | 0 | 0 | 0 | 6 |
| app | `src/onboarding` | 4 | 1 | 1 | 0 | 0 | 6 |
| app | `src/gototrack` | 0 | 4 | 1 | 0 | 0 | 5 |
| app | `src/rating` | 4 | 0 | 0 | 0 | 0 | 4 |
| app | `src/features` | 0 | 0 | 2 | 0 | 0 | 2 |
| app | `src/launch` | 1 | 0 | 0 | 0 | 0 | 1 |

### Most common drift values

The 15 most common per category; the JSON report lists all.

| App | Category | Values (count) |
| --- | --- | --- |
| admin | Colour | `#64748B` 4, `#FFFFFF` 4, `#3B3B3B` 3, `#00AA80` 2, `#00CC99` 2, `#04231B` 2, `#3B82F6` 2, `#465FFF` 2, `#7C3AED` 2, `#E4E4E4` 2, `#F1F1F1` 2, `#F9FAFB` 2, `#00000026` 1, `#005D46` 1, `#00B14F` 1 |
| admin | Font size | `10` 42, `11` 21, `0.7rem` 3, `12` 1, `13` 1, `32` 1, `9` 1 |
| admin | Line height | `20` 2, `1.2` 1, `18` 1, `19` 1 |
| admin | Spacing | `18` 10, `5` 8, `7` 7, `10` 2, `17` 2, `22` 2, `3` 2, `14` 1, `290` 1, `4` 1, `4.5` 1, `4.5rem` 1, `6` 1, `90` 1 |
| admin | Radius | `999` 4, `8` 3, `3` 2, `0.5rem` 1, `0.75rem` 1, `12` 1, `28` 1, `36` 1, `40` 1, `48` 1 |
| app | Colour | `#FFFFFF` 41, `#2563EB` 18, `#00CC99` 17, `#0F766E` 14, `#103522` 13, `#6366F1` 13, `#0EA5E9` 12, `rgba(255,255,255,0.9)` 12, `#7F1D1D` 10, `#00AA80` 8, `rgba(255,255,255,0.06)` 8, `rgba(255,255,255,0.92)` 8, `rgba(0,0,0,0.35)` 7, `rgba(0,0,0,0.45)` 7, `#1D4ED8` 6 |
| app | Font size | `15` 358, `13` 242, `17` 205, `20` 64, `28` 54, `22` 53, `16` 14, `12` 10, `40` 9, `14` 8, `34` 8, `24` 3, `9` 2, `10` 1, `180` 1 |
| app | Line height | `18` 162, `22` 132, `20` 90, `24` 54, `16` 30, `19` 26, `21` 21, `26` 18, `23` 15, `28` 15, `34` 15, `14` 11, `17` 8, `25` 8, `27` 7 |
| app | Spacing | `8` 403, `12` 392, `16` 329, `4` 219, `6` 133, `24` 122, `2` 117, `10` 93, `14` 76, `32` 63, `20` 57, `18` 39, `28` 25, `3` 25, `5` 13 |
| app | Radius | `16` 115, `12` 74, `24` 53, `999` 52, `20` 24, `14` 18, `10` 17, `8` 15, `28` 10, `18` 8, `34` 8, `26` 7, `4` 7, `3` 6, `6` 6 |

### Allow-list hits

| Rule | Findings |
| --- | ---: |
| `partner-brand-colours` | 38 |
| `partner-mark-black-white-red` | 7 |
| `thai-bank-colours` | 19 |
| `illustrations` | 23 |
| `admin-chart-colours-until-3356` | 51 |
| `admin-chart-text-sizes-until-3356` | 12 |
| `admin-chart-radius-until-3356` | 3 |

## Token sets compared with brand-shell

Rows follow brand-shell's colour keys. The other sets name colours differently, so each cell shows the key that plays the same role, matched by name and documented use, then its value, and whether that value is the same as brand-shell's. "Missing" means the set has no colour for that role.

| Set | Source |
| --- | --- |
| brand-shell | [`packages/brand-shell/src/tokens.ts`](../../packages/brand-shell/src/tokens.ts), `brandColors` |
| App theme | [`apps/app/src/theme/colorPalettes.ts`](../../apps/app/src/theme/colorPalettes.ts), `lightColors` and `darkColors` |
| Design guide | [`apps/app/src/design/guide/guideTokens.ts`](../../apps/app/src/design/guide/guideTokens.ts), `GUIDE` and `GUIDE_DARK` (approved 8 and 15 Oct 2026) |
| Admin redesign | [`docs/design/admin-redesign/guide/tokens.json`](../design/admin-redesign/guide/tokens.json), copied into the `ggc` block of [`apps/admin/src/app/globals.css`](../../apps/admin/src/app/globals.css) |
| Old admin | The `@theme` palette of the same `globals.css` |

### Colours, light

| Role (brand-shell key) | brand-shell | App theme | Design guide | Admin redesign | Old admin |
| --- | --- | --- | --- | --- | --- |
| primary | #00CC99 | `primary` #00CC99 (same) | `button` #00CC98 (differs) | `accent` #00805F (differs) | `brand-500` #465FFF (differs) |
| primaryDark | #00AA80 | `primaryDark` #00AA80 (same) | `green` #00AA80 (same) | missing | `brand-600` #3641F5 (differs) |
| primarySoft | #D8F8EF | `primarySoft` #D8F8EF (same) | `tint` #E6FAF5 (differs) | `accent-soft` #E7F6F0 (differs) | `brand-50` #ECF3FF (differs) |
| accent | #005D46 | `accent` #005D46 (same) | `greenText` #005D46 (same) | `accent-strong` #006B52 (differs) | missing |
| accentSoft | #007D5E | `accentSoft` #007D5E (same) | missing | missing | missing |
| ink | #3B3B3B | `ink` #3B3B3B (same) | `ink` #1F2421 (differs) | `ink` #1F2421 (differs) | `gray-800` #1D2939 (differs) |
| muted | #7F7F7F | `muted` #7F7F7F (same) | `ink2` #56605C (differs) | `ink-muted` #56605C (differs) | `gray-500` #667085 (differs) |
| textSoft | #989898 | `textSoft` #989898 (same) | `ink3` #6B7570 (differs) | `ink-faint` #626C67 (differs) | `gray-400` #98A2B3 (differs) |
| background | #F1F1F1 | `background` #F1F1F1 (same) | `page` #FFFFFF (differs) | `page` #F4F6F5 (differs) | `gray-50` #F9FAFB (differs) |
| card | #FFFFFF | `card` #FFFFFF (same) | `card` #FFFFFF (same) | `surface` #FFFFFF (same) | `white` #FFFFFF (same) |
| field | #FFFFFF | `field` #FFFFFF (same) | missing | `field` #FFFFFF (same) | missing |
| fieldMuted | #FAFAFA | `fieldMuted` #FAFAFA (same) | `surface` #F4F6F5 (differs) | `subtle` #F4F6F5 (differs) | missing |
| border | #E4E4E4 | `border` #E4E4E4 (same) | `line` #E4E4E4 (same) | `line` #E6EAE8 (differs) | `gray-200` #E4E7EC (differs) |
| borderStrong | #D8E2D9 | `borderStrong` #D8E2D9 (same) | `lineStrong` #D5DAD8 (differs) | `line-strong` #C9D1CD (differs) | `gray-300` #D0D5DD (differs) |
| link | #0064D6 | `link` #0064D6 (same) | missing | `info` #2457C5 (differs) | `brand-500` #465FFF (differs) |
| danger | #CD0D0D | `danger` #CD0D0D (same) | `red` #C2410C (differs) | `danger` #C2410C (differs) | `error-500` #F04438 (differs) |
| warningSoft | #FFF7E6 | `warningSoft` #FFF7E6 (same) | `amberBg` #FFF4E0 (differs) | `warning-soft` #FDF1E4 (differs) | `warning-50` #FFFAEB (differs) |
| white | #FFFFFF | `white` #FFFFFF (same) | `white` #FFFFFF (same) | `on-accent` #FFFFFF (same) | `white` #FFFFFF (same) |

### Colours, dark

| Role (brand-shell key) | brand-shell | App theme | Design guide | Admin redesign (tokens.json only) |
| --- | --- | --- | --- | --- |
| primary | #00CC99 | `primary` #00CC99 (same) | `button` #00CC98 (differs) | `accent` #20C7A1 (differs) |
| primaryDark | #33D9AD | `primaryDark` #33D9AD (same) | `green` #33D9AD (same) | missing |
| primarySoft | #0D3D32 | `primarySoft` #0D3D32 (same) | `tint` #0D3D32 (same) | `accent-soft` #1F3A31 (differs) |
| accent | #5EEAD4 | `accent` #5EEAD4 (same) | `greenText` #33D9AD (differs) | `accent-strong` #5FE0BD (differs) |
| accentSoft | #2DD4AA | `accentSoft` #2DD4AA (same) | missing | missing |
| ink | #E8ECEA | `ink` #E8ECEA (same) | `ink` #E8ECEA (same) | `ink` #EEF2F0 (differs) |
| muted | #9AA3A0 | `muted` #9AA3A0 (same) | `ink2` #AEB7B4 (differs) | `ink-muted` #B4BEB9 (differs) |
| textSoft | #6B7572 | `textSoft` #6B7572 (same) | `ink3` #9AA3A0 (differs) | `ink-faint` #8E9994 (differs) |
| background | #0F1110 | `background` #0F1110 (same) | `page` #0F1110 (same) | `page` #121614 (differs) |
| card | #1A1F1D | `card` #1A1F1D (same) | `card` #1A1F1D (same) | `surface` #1A1F1D (same) |
| field | #121615 | `field` #121615 (same) | missing | `field` #151917 (differs) |
| fieldMuted | #161B19 | `fieldMuted` #161B19 (same) | `surface` #161B19 (same) | `subtle` #232A27 (differs) |
| border | #2A302E | `border` #2A302E (same) | `line` #2A302E (same) | `line` #2A322F (differs) |
| borderStrong | #3A4541 | `borderStrong` #3A4541 (same) | `lineStrong` #3A4541 (same) | `line-strong` #3A4440 (differs) |
| link | #5B9BFF | `link` #5B9BFF (same) | missing | `info` #9BB8FF (differs) |
| danger | #F87171 | `danger` #F87171 (same) | `red` #F87171 (same) | `danger` #FF9B78 (differs) |
| warningSoft | #3D3520 | `warningSoft` #3D3520 (same) | `amberBg` #3D3520 (same) | `warning-soft` #33281D (differs) |

The old admin has no dark palette to compare: its dark mode lays white at low opacity over `gray-900` (for example `dark:bg-white/[0.03]`). The admin redesign's dark values exist only in `tokens.json`; its stylesheet ships the light values, because dark mode is parked (owner, 14 Oct 2026).

### What the colour tables show

- **App theme:** equal to brand-shell for every shared key, in both themes. It adds nine keys that brand-shell does not have: `placeholder`, `onPrimary`, `onPrimaryDark`, `disabledAction`, `onDisabledAction`, `panelRaised`, `panelLine`, `controlLine` and `warning` (`#B26A00`, dark `#E0A95C`).
- **Design guide:** keeps brand-shell's dark grounds and lines, its light border (`#E4E4E4`) and two of its greens (`#00AA80`, `#005D46`). Its button is `#00CC98` in both themes, its light page is white and its light surface `#F4F6F5`, its tint `#E6FAF5`, and its light greys are green-tinted (`#1F2421`, `#56605C`, `#6B7570`) where brand-shell's are neutral.
- **Admin redesign:** a separate palette. Its stylesheet block equals `tokens.json` for 41 of 42 colours; the 42nd, `focus`, points at `accent` in both. Its ink and muted greys are the design guide's (`#1F2421`, `#56605C`).
- **Old admin:** Tailwind ramps with an indigo brand (`brand-500` `#465FFF`); only white is shared with brand-shell.

### Text sizes

Each scale as its token file declares it, in px.

| Scale | Font sizes | Line heights | Source |
| --- | --- | --- | --- |
| brand-shell | 12, 14, 15, 20, 26, 28, 32 | 16, 20, 23, 28, 40 | `brandTypography` in `packages/brand-shell/src/tokens.ts` |
| App theme | 13, 15, 17, 22, 28, 34, 44, 56 | 18, 20, 22, 23, 28, 41, 52, 64 | `typography` in `apps/app/src/theme/tokens.ts` |
| Design-mix ladder, when its text rules are on | Words: 12, 14 and 16 (10 in the tab bar; greetings keep larger even sizes). Numbers: 12 to 16, then 20, 28 and 34 | 14, 16, 20, 22, 24, 28, 34, 40 | `apps/app/src/design/designMixType.ts` |
| Design guide | 10, 12, 14, 16, 20, 22, 28, 44 | 14, 16, 20, 22, 24, 28, 34, 52 | `GUIDE_LINE` in `guideTokens.ts` |
| Admin redesign | 12, 14, 16, 20, 28, and 13 for small controls in the stylesheet only | 16, 18, 20, 24, 28, 36 | `tokens.json` and the `ggc` block of `globals.css` |
| Old admin design set | 11, 14, 16, 18, 24, 36 | 16, 20, 24, 26, 32, 44 | `apps/admin/src/lib/adminDesignSet.ts` |

The same scales by role, as size over line height. The design guide and the design-mix ladder define sizes, not roles, so they are not in this table.

| Role | brand-shell | App theme | Admin redesign | Old admin design set |
| --- | --- | --- | --- | --- |
| Page title | `pageTitle` 32/40 | `pageTitle` 34/41 (16/22 with design-mix) | `page-title` 28/36 | `hero` 36/44 |
| Section title | `sectionTitle` 26 | `sectionTitle` 28 (16/22 with design-mix) | `section-title` 20/28 | `mainHeader` 24/32 |
| Block title | `title` 20/28 | `title` 22/28 | `card-title` 16/24 | `mediumHeader` 18/26 |
| Body | `body` 15/23 | `body` 17/23 | `body` 14/20 | `mediumDescription` 14/20 |
| Button | `action` 15/20 | `action` 17/22 | `label` 14/20 | missing |
| Label | `label` 14/20 | `label` 15/20 | `label` 14/20 | `smallHeader` 14/20 |
| Caption | `caption` 12/16 | `caption` 13/18 | `caption` 12/16 | `smallDescription` 11/16 |
| Headline or large number | `headline` 28 | `headline` 28, `display` 44/52 | `stat-large` 28/36 | missing |

The customer app's literal font sizes measured against these scales (a value can sit on more than one):

| Literal font sizes in the customer app | Count |
| --- | ---: |
| All, outside token files | 1,036 |
| Equal to an app theme step | 921 |
| Equal to a brand-shell step | 494 |
| Equal to a design guide step | 205 |
| Equal to an admin redesign step | 392 |
| On none of these four scales | 18 |

### Spacing and radius

| Scale | Spacing (px) | Corner radius (px) |
| --- | --- | --- |
| brand-shell | 6, 10, 16, 24, 32, 40, 56 | 8, 16, 24, 999 |
| App theme | 6, 10, 16, 24, 32 | 8, 16, 24, 999, equal to brand-shell |
| Design guide | 16 (page edge) | 999 (full round); other corners are written in the guide components |
| Admin redesign | 2, 4, 6, 8, 10, 12, 16, 20, 24, 48 | 6, 8, 10, 12, 14, 999 |
| Old admin | Tailwind's 4 px steps | Tailwind's steps |

[`docs/UI_DESIGN_SYSTEM.md`](../UI_DESIGN_SYSTEM.md) leaves corner radius to each surface. Spacing is compared by absolute value, so a margin of `-4` counts as 4. Of the customer app's 2,238 literal spacing values, 774 equal a brand-shell step (755 if the sign is kept), 1,694 are multiples of 4, and 250 match neither brand-shell nor the admin redesign. Of its 453 literal radii, 235 equal a brand-shell step and 103 match neither scale.

These shares come from the `values` lists of the JSON report and the scales above; they help the scale decisions, which belong to their own tickets.

## Allow-list proposal

The allow-list lives in [`scripts/design-tokens/policy.json`](../../scripts/design-tokens/policy.json) so that #3357 can review and change it without changing the script. Each rule names its category, the exact files it applies to, the exact values it allows there, and a reason. The script refuses a rule that leaves out the files or the values, so no rule can allow a value everywhere or wave a whole file through. The counts above already apply it.

| Rule | Files | Values | Findings | Ends |
| --- | --- | --- | ---: | --- |
| `partner-brand-colours` | The six files that draw sign-in, social or messaging marks: `ProfileSocialBrandIcons.tsx`, `SocialBrandIcons.tsx`, `SettingsGuideCommunity.tsx`, `CustomerLineOfficialFab.tsx`, `CustomerAuthScreen.tsx` and the admin's `SignUpForm.tsx` | 25 partner colours: LINE (`#06C755`, `#00C500`), Facebook (`#1877F2`), Google (`#4285F4`, `#34A853`, `#FBBC05`, `#EB4335`, and the drawn `#FBBB00`, `#518EF8`, `#28B446`, `#F14336`), Telegram (`#2AABEE`, `#229ED9`), Microsoft (`#F1511B`, `#80CC28`, `#00ADEF`, `#FBBC09`), WalletConnect (`#3B99FC`), LinkedIn (`#0A66C2`), Instagram (`#E4405F`, `#E1306C`), X (`#0F1419`), Discord (`#5865F2`), GitHub (`#181717`), Crunchbase (`#146AFF`) | 38 | Permanent; reviewed when a partner changes its brand |
| `partner-mark-black-white-red` | The three files that only draw marks: `ProfileSocialBrandIcons.tsx`, `SocialBrandIcons.tsx`, `SettingsGuideCommunity.tsx` | `#000000` (X, AngelList), `#FFFFFF` (glyphs inside marks), `#FF0000` (YouTube) | 7 | Permanent |
| `thai-bank-colours` | `thaiBanks.ts` and `MethodMark.tsx` | The 18 bank colours | 19 | Permanent |
| `illustrations` | Five SVG art files: `WithdrawMethodEmptyIllustration.tsx`, `GoLinkGuidelineIllustrations.tsx`, `CashbackTipIllustration.tsx`, `QuestCoinIcon.tsx`, `GoGoPassMark.tsx` | The 21 colours of the art itself | 23 | Permanent; new art joins by review |
| `admin-chart-colours-until-3356` | Five admin chart files: `StatisticsChart.tsx`, `ExecutiveBarChart.tsx`, `ExecutiveLineChart.tsx`, `UserScoringPanel.tsx`, `statisticsChartTheme.ts` | The 17 colours in their ApexCharts and Recharts options, as plain values only: since #3357 the rule carries `"classNames": false`, so the 12 summary-card classes in `statisticsChartTheme.ts` count | 51 (39 since #3357) | When #3356 keeps one chart library and maps it to the `ggc` chart tokens |
| `admin-chart-text-sizes-until-3356` | The four chart components among them | Font sizes 10, 11 and 12 | 12 | As above |
| `admin-chart-radius-until-3356` | `StatisticsChart.tsx`, `ExecutiveBarChart.tsx`, `ExecutiveLineChart.tsx` | Radius 8 and 10 | 3 | As above |

Left as drift on purpose, because each could read a token or a shared mark:

- Ordinary colours in mark and art files: the ink `#1F2421` behind two community marks in `SettingsGuideCommunity.tsx`, the Apple fill `#3B3B3B` in `ProfileSocialBrandIcons.tsx`, the light sides `#E8F8F2` and `#F3F4F6` of two `pickThemed` calls and a badge style in `GoLinkGuidelineIllustrations.tsx`, and the brand green `#00CC99` in `QuestCoinIcon.tsx`.
- Partner colours outside the mark files, such as the social link colours and the demo shop "Glow Theory" (`#4285F4`) in `src/design/webDesignParity.ts`, and the white and black inside the marks that `CustomerAuthScreen.tsx` draws inline instead of using the mark components.
- Local palettes that copy theme values: `src/design/webDesignParity.ts` (140 colours), `src/components/v2/chat/chatTokens.ts`, `src/widgets/walletWidgetPalette.ts`, `src/design/guide/guideDockGlass.ts` and the admin's `src/lib/couponCardStyle.ts`. Each is a candidate to become a token file or to read the theme, a choice for #3347.
- The style helpers in `src/theme/` that are not token files: `sectionHeader.ts`, `dataListRow.ts`, `premiumPanelCard.ts` and `profileHeroContrast.ts`.
- The light side of `pickThemed(colors, "#hex", colors.token)` anywhere, which keeps an exact light hex beside a dark token.
- The literal colours in the admin's `globals.css` (flatpickr, scrollbar, task card, dialog backdrop), which can read the `--color-*` variables. The dark token definitions in its `.dark` rule are not in this list, because they are not drift (see [Known limits](#known-limits)).

## The ratchet in CI

Since #3357 a new literal that no other check covers fails the pull request checks. Each app has its own baseline of the findings it already had, and its own CI job checks it:

| App | Baseline | Runs in | Findings |
| --- | --- | --- | ---: |
| Admin | [`scripts/design-tokens/baseline.admin.json`](../../scripts/design-tokens/baseline.admin.json) | `npm run lint:design-tokens`, part of the admin `lint` and `lint:ci` (CI job "admin · lint:ci" and the pre-push gate). It checks the customer app's baseline too, because the script reads every file through the admin's `design-set.mjs` and a change to that file alone runs only the admin jobs | 150 on `d552d45fd` (194 on `2f0a3a4f7`, while the dark token definitions still counted) |
| Customer app | [`scripts/design-tokens/baseline.app.json`](../../scripts/design-tokens/baseline.app.json) | `apps/app/src/__tests__/design-token-ratchet.test.ts`, part of the app unit suite (CI job "app · tests (3 shards + merge)" and the pre-push gate) | 5,323 on `2f0a3a4f7` and `d552d45fd` |

The script, the policy and both baselines sit under `scripts/`, so a change to any of them alone runs the delivery job, where `scripts/design-tokens/audit.test.mjs` checks the whole tree against both baselines. That suite scans whole trees in child processes, so `test:delivery-scripts` runs it after the other delivery tests, not in the same parallel `node --test` run: there it starved a test with a 3 s budget on the 4-vCPU runner. It is a source scan with no build, so it fits the lean CI rule. The admin count at `2f0a3a4f7` was higher than the 122 above because the admin grew between `ac7869220` and `2f0a3a4f7`, because the chart rule no longer covers the 12 summary-card classes, and because the 44 dark token definitions in `globals.css` still counted. They stopped counting in #5662 round 4, which brought the admin to 150.

From the repository root:

```sh
npm run design-tokens:check      # both apps, as CI does
npm run design-tokens:baseline   # rewrite both baselines after fixing drift
npm run design-tokens:audit      # the full report in Markdown
npm run test:design-tokens       # the script's own tests
```

- **When the check fails on a new finding:** use a token; or add a `design-ok:` comment on the line or within the five lines above that says why the literal is right; or propose an allow rule in `policy.json` for review. Rewriting the baseline is not the fix, and the message names it only when a new finding has the same category and value as a stale entry from a file that no longer exists, which is what a moved or renamed file looks like. Then rewrite the baseline and commit it with the move; the total stays the same. A fix in one file next to a new copy of the same value in another file that still exists is new drift: fix the new copy.
- **When the check fails on a stale entry:** the drift was fixed. Rewrite the baseline and commit it with the fix. Leave `policy.json` alone.
- **The baseline only shrinks.** It pins only "not covered" findings, by file, category and value with a count, one per line. `ceilings` in `policy.json` caps each app's total (admin 150 on `d552d45fd`, customer app 5,323). `--check` fails on a baseline over its ceiling. `--write-baseline` refuses, and leaves the old file, when an app's total would go over its ceiling or over the previous baseline's total. The previous baseline is the file, or the copy committed at `HEAD` when the file was deleted or a merge left conflict markers in it. Use growth only when the audit itself counts more after a change to `audit.mjs` or `policy.json`.
- **Growth takes the ceiling line the refusal prints**, for example `"app": { "max": 5324, "raisedFor": "1a2b3c4d5e6f" }`. `max` is the cap, and `raisedFor` is the stamp of the exact baseline the growth writes. Set that line in the same change and rewrite again. Committing it before the rewrite works too. A reviewer sees the line and must agree to every new entry. A ceiling raised or lowered by hand agrees to nothing, and a stamp agrees to that one baseline and nothing after it. Two growths from the same main write different stamps on the same line, so the second merge conflicts. To resolve it, keep main's line and rewrite on the merged tree, which prints the next line to agree to. Before #5662 round 4 a growth set the ceiling to the new total. Two growths then both changed `"app": N` to `N + 1`, git merged that identical edit with no conflict, and main ended over its ceiling. A ratchet change can write the ceiling back as a plain number.
- **Fixes never edit the same line.** A fix lowers the baseline only. It leaves the ceiling alone, so between ratchet changes the ceiling sits above the baseline, and `--check` and `--write-baseline` print by how much. A separate ratchet change lowers each ceiling to its baseline. Fixes in entries that are not next to each other in the baseline edit separate lines and merge. Git takes changes on neighbouring lines as one change, so fixes of two neighbouring entries conflict. When a count changes, or an entry is new, its line also carries the hash of its file (`sourceHash`), so two fixes of different copies in one entry, or two growths that add one value to one file, write different lines and the second merge conflicts. Without the hash, git would merge the two identical lines into a count that is wrong. To resolve any conflict in a baseline, rewrite it on the merged tree; never keep both sides. Before #5662 round 3 a fix also had to lower the ceiling to equal the baseline. Two fixes then changed `"app": 5323` to `5322`, git merged that identical edit with no conflict, and main went red under a ceiling that was now too high.
- **What it does not stop.** A person can still add a line to a baseline by hand while the ceiling is above it. The diff shows that line, and the next ratchet change closes the gap. Two changes that edit a ceiling and a baseline by hand, without the rewrite, can still merge over the ceiling. `--check` then fails on main and its message says how to recover. The admin's text classes are pinned by the design-set check's own baseline (`apps/admin/scripts/design-set-baseline.json`), and its `--update-baseline` path now refuses growth the same way: previous total and `ceilings."design-set"` in `apps/admin/scripts/design-set-policy.json`, with a stamped raise for an agreed growth ([#5735](https://github.com/mygogocash/gogocash-monorepo/issues/5735)).
- **Exit codes.** `--check` exits 1 on a new finding, on a finding that appears more often than recorded, on an entry that no longer matches anything, and on a baseline over its ceiling. It exits 0 when clean, and 2 on a bad argument, policy or baseline, or on a policy with no ceiling for the app. `--write-baseline` exits 1 when it would go over a ceiling, or grow a baseline, without the stamped ceiling line. `--root <dir>` scans another checkout with that checkout's own `policy.json`. The tests use it with fixture repositories, and no CI command passes it.
- **What the ratchet covers.** Every literal colour, font size, line height, spacing and radius, on a scale or not. A typed `padding: 16` fails as well as `padding: 13`, because the rule is to read the value from a token. The card's scope asked for off-scale values only, and the founder chose this strict rule on 7 Nov 2026 (#3357). The GoGoLink v2 guard (`golink-v2-boundary.test.ts`) accepts a literal on its scale and counts a `v2Type` read as a sized style, so a new or migrated GoGoLink file that reads `v2Type` passes both checks.
- **The allow-list** is [`policy.json`](../../scripts/design-tokens/policy.json): partner brand colours, Thai bank colours and illustration art, all permanent, and three admin chart rules that end with #3356. A rule with `"classNames": false` covers plain values only, so the same value in a Tailwind class in the same file still counts.

## What changed in review

The first version of this page (commit `94ef74329`) was reviewed on 1 Nov 2026. The changes, all counted on the same `ac7869220`:

| Change | Effect on the counts |
| --- | --- |
| Token files are named one by one instead of all of `apps/app/src/theme/`, so the four style helpers there count | Customer app +20: 13 colours, 2 font sizes, 1 line height, 2 spacing, 2 radius |
| Partner colours are allowed only in the files that draw partner marks, and every allow rule now names both its files and its values | Customer app colours allowed 97 to 83; the 14 that now count are the five partner colours in `webDesignParity.ts`, `#1F2421` twice and `#3B3B3B` in mark files, four interface colours in `GoLinkGuidelineIllustrations.tsx`, and `#00CC99` twice in `QuestCoinIcon.tsx` |
| CSS `@apply` class lists are read | Admin +1 font size and +1 radius, both in `globals.css` |
| Percentages with decimals no longer count, as whole percentages already did not | Customer app spacing -2 (`-3.25%` and `-6.16%` in `CustomerShopDetailScreen.tsx`) |
| `rgb()` with Tailwind underscores counts, a short hex made only of mixed letters (`#add`) or running into a dot does not | No change at this commit |
| "Already blocked by the design-set check" now reads files the way that check does | No change at this commit (68 font sizes, 0 colours) |
| The command rejects an empty argument or a baseline of the wrong shape with exit 2, and runs when started through a symlink | No change to the counts |
| Comparison tables: the design guide's background is its `page` in both themes, its `fieldMuted` role is its `surface`, and its dark primary is `button` (`#00CC98`); spacing is compared by absolute value, now stated | No change to the counts |

Not covered by any check, before and after: customer app 5,278 to 5,310, admin 120 to 122. Raw colours outside token files after the allow-list: customer app 891 to 918, admin 59 (unchanged); without the allow-list, customer app 1,001 and admin 114 (the first version gave 988 and 140, where 140 also held the 26 `design-ok:` colours).

## Reproduce

The counts describe the application code at `ac7869220`. The change that adds this page touches only `scripts/design-tokens/` and `docs/frontend/`, so running the script on that change gives the same numbers:

```sh
node scripts/design-tokens/audit.mjs --commit ac7869220c103f2dd5485ecc0d90f9b6b30dce08
node scripts/design-tokens/audit.mjs --commit ac7869220c103f2dd5485ecc0d90f9b6b30dce08 --json - > token-drift.json
```
