# Widths and themes

What a redesigned admin page must do at each window width and in each theme, where the code that decides it lives, and how it is checked. The frame and the kit do most of the work. A page's job is to use them and to be listed in the width harness.

All of this applies to a page drawn in the redesigned frame (design-mix piece `frame`). `NEXT_PUBLIC_ADMIN_DESIGN_MIX` is `all` or a comma list of pieces, and it fails closed: unset, empty or `none` leaves the admin classic. The width harness turns every piece on with `all`. A page drawn outside the frame keeps the classic layout, and its side panel stays 440px at every width (see the [DetailPanel card](components/DetailPanel/README.md)).

## Widths

Tailwind's breakpoints are set in `app/globals.css`: `sm` 640, `md` 768, `lg` 1024, `xl` 1280 and `2xl` 1536 px. "Below 768px" means strictly under (`max-md`), so a 768px window gets the table, not the cards.

| Window | What changes | Card |
|---|---|---|
| Below 640px | The top bar is one row: the open page's crumb, a 44px search icon that opens the command palette, and the 44px account button. The account menu is a bottom sheet. (`frame/phoneWindow.ts`) | [AdminShell](components/AdminShell/README.md) |
| Below 768px | A bottom dock replaces the rail: four sections plus More (a role with five sections or fewer has no More), icon and label always shown, each button at least 48px tall, above the home bar's safe area. It hides while the on-screen keyboard is open. Its height plus the safe area is published as `--admin-dock-height`, and every sticky or fixed bottom bar and toast leaves that space free. A side panel opens as a full-screen sheet with Back to the list, and the list behind it is inert, so it takes no focus or clicks. A DataTable that opted in draws cards, not a table. (`frame/FrameDock.tsx`, `frame/AdminFrame.tsx`, `ui/DetailPanelDock.tsx`) | [AdminShell](components/AdminShell/README.md), [DetailPanel](components/DetailPanel/README.md), [DataTable](components/DataTable/README.md) |
| 768 to 1023px | The rail alone. A rail button opens that section's pages in a sheet. The side panel docks 440px wide over the page's right edge, and a DataTable is a table again. | [AdminShell](components/AdminShell/README.md) |
| 1024px and up | The rail and the section menu. | [AdminShell](components/AdminShell/README.md) |
| Below 1440px | A DataTable column marked `priority: "low"` is hidden, and from 1440px every column shows. The name and the action stay pinned while a table scrolls sideways. (`ui/DataTable.tsx`) | [DataTable](components/DataTable/README.md) |
| 1760px and up | An open docked side panel keeps its 440px strip clear: the page area's right padding grows to the panel's width plus 24px, so the last column and the row actions stay in view. Narrower, the panel covers the list's right edge. (`frame/frameNav.ts`) | [DetailPanel](components/DetailPanel/README.md) |

### Page width

Every page sits in one `PageContainer` (`ui/PageContainer.tsx`). A wide page, which is any page with a list, a table, a queue, a dashboard, a report or a member's detail, fills the main panel. A reading page, which is a form and nothing else, stops at 1040px and sits in the middle. A page with a DataTable is never a reading page (`src/redesign/pageContainer.guard.test.ts` pins each page's width).

### What never happens

- The page never scrolls sideways. A dense report table scrolls inside its own frame. While the table is wider than the frame, the frame is a tab stop and a region named "<title>, scrolls sideways", with an edge fade on each cut side.
- Every visible control sits inside the window.
- A control is a touch target. Dock buttons are at least 48px. The rail's buttons and the day and night switch are 44px. On a stacked card, the copy buttons, the selects and every control in the "Actions for <record>" group are at least 44px, and a status pill never stretches to fill an action group (`e2e/width-harness/measure.ts`).

The list of pages that draw stacked cards is [s12-stacked-pages.md](../v2/s12-stacked-pages.md).

## Themes

The admin has two themes, light and dark (founder decision D2 on #4348, built in #4358; see [theme-scope](../../../../knowledge/surfaces/theme-scope.md)). Do not default to dark.

**Which theme shows.** The saved choice wins. With nothing saved, the computer's setting (`prefers-color-scheme`) decides, and the page follows it live while nothing is saved. A saved Light stays light on a dark computer. Nothing is saved until someone presses a switch.

**Where the choice is kept.** In the browser's `localStorage`, under the key `theme`, with the value `light` or `dark`. Any other value counts as nothing saved (`lib/themeStorage.ts`). With site data blocked the read throws, so both reads are guarded and the page follows the computer (#5705 S5).

**First paint.** `THEME_INIT_SCRIPT` (`lib/themeInitScript.ts`) runs before the page draws, from the root layout. It reads the saved choice, then the computer's setting, and sets the `dark` class and `color-scheme` on `<html>`, so there is no flash. `ThemeContext` takes over after load.

**What `dark:` reads.** The `dark` class on `<html>`, not the media query (`@custom-variant dark` in `app/globals.css`). That is why a page can be dark on a light computer.

**Where to change it.**
- On the desktop and tablet rails, a 44px icon button under Settings.
- On a phone, a labelled row at the top of the More sheet, or a row in the account menu when the dock has no More.
- In Account settings, the radio group named Appearance, which shows and sets the same theme.

The switch's name says what a press does, "Switch to dark mode" or "Switch to light mode", with a moon while light and a sun while dark. A press saves the choice (`frame/FrameThemeSwitch.tsx`, `context/ThemeContext.tsx`).

**Tokens.** A page under `src/redesign` paints with the `ggc` tokens and nothing else. `app/globals.css` holds each colour twice: the light value in `@theme` and the dark value in the `.dark` block. Names and values come from `docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json`, and `src/app/ggcTokens.css.test.ts` pins both. A shadow reads `--ggc-shadow-*` first, so dark can set its own.

**Special cases.**
- The dim behind a dialog and the phone drawer is its own token, `--color-ggc-scrim`: `#1f2421` in light and `#000000` in dark, so dark dims to black and never washes light (#5705 S3).
- A filled mint button keeps dark text on bright mint in dark: `--color-ggc-on-accent` is `#0b0f0d` there (founder decision 6 on #5704).
- The browser bar's `theme-color` is the ggc `page` token while the redesigned frame is on screen, and the classic white or gray-900 on the sign-in pages, the password pages and a bare 404 (`components/theme/ThemeColorMeta.tsx`, pinned to the tokens file by its test).

**Raw colours.** In `src/redesign` a raw colour class such as `bg-[#EAF0FB]` needs a `dark:` twin, or a `dark-ok:` comment whose reason names the colour's value. A `design-ok:` comment never excuses it. `npm run lint:dark-pairs -w gogocash-admin` is the gate, part of `lint:ci`, and its fixtures are in `apps/admin/lint-fixtures/dark-mode/`.

**Contrast.** The bar is WCAG: text at least 4.5:1, and a control's own outline or icon at least 3:1. The dark fixes of #5705 S2 were measured to it, and every redesign placeholder meets 4.5:1 in both themes (#5705 S5). The axe sweep judges text contrast (`color-contrast`) in both themes.

## How widths and themes are checked

| Check | Run | What it judges |
|---|---|---|
| Width harness | `npm run test:e2e:width -w gogocash-admin` | Every built page at 360, 390, 768, 1024, 1280 and 1920 px in light and dark. One Playwright project per width and theme, from `360-light` to `1920-dark`. |
| Table fit | `npm run test:e2e:table-fit -w gogocash-admin` | The kit DataTable at 1024, 1280 and 1440 px in both themes: pinned columns, hidden low-priority columns, the sticky header. |
| Axe sweep | `npm run test:axe -w gogocash-admin` | Every built page at 390 and 1280 px in both themes, against the WCAG 2.1 A and AA rules with `color-contrast` on. See [agent-contract](../../../../knowledge/admin/agent-contract.md). |
| Dark gate | `npm run lint:dark-pairs -w gogocash-admin` | A light surface or a raw colour with no `dark:` twin. |
| Real preview | the preview-check skill (`.claude/skills/gogocash-preview-check/SKILL.md`), `--widths 390,768,1024,1280 --dark` | A real admin, not the mock: any width from 320 to 2560 px, the default being 1280 alone. Each shot is named by width and theme. |

The three Playwright checks run on the mock admin with every piece on (`playwright.width.config.ts`). They are not in CI yet: wiring them in is a `.depot/**` change that the founder merges. Founder decision 4 on #5704 applies meanwhile: no section retires its classic pages until its pages pass the width check at 390 and 768 px.

### What the width harness checks on each page

Before it measures, the harness checks that the page drew what it claims: the HTTP status, no redirect, the route's heading, the `dark` class matching the project's theme, and the frame. The theme under test is stored as `theme` before the page's first script runs, because the saved choice wins over the computer's setting. Then, in one run that lists every problem:

1. Every mock read the page made was answered, except the route's declared `mockGaps`, and the page threw no uncaught error.
2. The page does not scroll sideways: `scrollWidth - innerWidth` is at most 1.
3. Every visible control sits inside the window. A control in a box that scrolls sideways counts when that box is inside.
4. From 1280px, a wide page fills the main panel and a reading page stops at 1040px.
5. A list that opted into stacked cards is cards below 768px and a table from 768px, never both. Below 768px its controls are 44px, and a menu opened from a card sits inside the window.
6. A page with a side panel: the panel opens, focus moves in, its controls sit inside the window, it closes, and focus returns to the button that opened it. Below 768px the sheet takes the window's whole width, the list behind it is inert, and Back to the list closes it.

The pages the harness visits are `WIDTH_HARNESS_ROUTES` (`e2e/width-harness/routes.ts`). The agent-contract sweep reads the same list. A page with no entry is not measured, so `src/config/adminDesignMix.harnessRoutes.test.ts` fails in CI when a page that switches on the design mix has none. A read the mock cannot answer is declared in `mockGaps`, and the page is then reported as partly measured, never as passing. A second spec, `e2e/width-harness/phone-top.spec.ts`, holds the top of a page on a phone at 320, 360, 390 and 768 px.

## Before you call a page done

1. Put the page in `PageContainer`, wide or reading.
2. On a list or queue page, opt the list into stacked cards, pin its name and action columns, and mark a low-value column `priority: "low"`.
3. Paint with `ggc` tokens. If a raw colour is unavoidable, give it a `dark:` twin.
4. Add the page to `WIDTH_HARNESS_ROUTES`, then run the width harness and the axe sweep, and read the result in both themes.
5. The harness measures the mock admin. To see real data and real API errors, capture the page on the real preview with `--widths 390,768,1024,1280 --dark`.
