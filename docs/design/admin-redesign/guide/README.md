The GoGoCash admin is a work tool. Admins scan it, compare rows and act on money. Every page puts the summary before the detail, shows state in words as well as colour, and makes the money rules visible where the money moves. Build every new admin page from these rules and the components here. Pages 1–5 on the design canvas are the approved reference.

## Content fundamentals

**Voice.** Plain, short, specific. Write what the admin recognises, not how the system is built: "Partner has the order", not "under_review". Address the admin as "you" ("Submitted by admin.ad (you)"). Never apologise, never joke, no emoji.

**Casing.** Sentence case for every title, label, button, pill and menu item: "Give a reward", "Review reward", "Missing conversion details". Never Title Case, even when a request is typed in Title Case. Brand and partner names keep their own case: "Involve Asia", "GoGoPass Plus", "Shopee TH".

**Actions say what happens.** Buttons name the result: "Give 2 rewards", "Add note", "Save photo". A step that cannot be undone says so beside its tick box: "Each reward goes into its member's wallet on its paid date, and this can't be undone here."

**Labels mark the exception.** Mark only optional fields "(optional)". Required fields carry no marker. Errors say what is allowed: "A number above 0, up to 2 decimals, no commas"; "dd/mm/yyyy, today or later"; "Today: 09:30 or later".

**Data formats.** Use these exactly:

| What | Format | Example |
|---|---|---|
| Date and time on one line | `dd/mm/yyyy · hh:mm` | 14/10/2026 · 20:41 |
| Date and time in a table cell | date on line 1, time below in `caption` | 14/10/2026 / 20:41 |
| Money | two decimals, thousands commas, then the currency code | 1,290.00 THB |
| IDs, order IDs, account numbers, IPs, links | `id` or `id-body` (mono), with a copy button | 66f1c2a9e4b07d3a1c5e8f20 |
| Phone numbers | `body` (never mono) | +66 81 234 5678 |
| A member | username (D3) in `body-strong`, user ID below in `id` with a copy button; ID alone when there is no username | see MemberCell |
| Counts with short labels | label on the same line as the number | 32 claims · 7 to send |

**Sample data.** Drafts and mocks use sample data only: example.com emails, documentation IP ranges (203.0.113.x, 198.51.100.x) and the sample members, shown by username (somchai.p, mali.t and the others; D3). A real document used as a mock is anonymised first. The approved transfer slip shows the sample recipient "นายสมชาย ใจดี". Every mocked page carries the dashed "Sample data" chip next to its title.

## Visual foundations

**Colour.** Neutral-first. `surface` panels sit on `page`. Text is `ink`, secondary text `ink-muted`, captions `ink-faint`. The brand green `accent` is used for primary buttons, links, the selected nav item and the focus ring, and is otherwise kept rare. Status colours mean status only:
- `info` blue: New, Scheduled and Awaiting details.
- `accent-strong` green: done and positive states (Approved, Paid, Verified, Unfrozen, Done, Default, Active, Can withdraw), and the Giveaway reward type.
- `warning` amber: needs a look.
- `danger-strong` on `danger-soft` red: Rejected and frozen wallets (the Freeze pill). `danger`: errors and invalid fields. Pages 2–3 draw Rejected and Frozen in `danger`, an open question in #3507.
- `gold`, `violet` and `plus`: categories (reward types, membership), never state.

Amber notices (`notice`, `notice-line`, `notice-ink`) carry rules the admin must not miss. Green tints (`accent-tint`) carry confirmations, selected rows and the review list.

**Type.** DM Sans for everything (`sans`), the system mono for IDs (`mono`). The scale:
- `page-title` (28/36, 700)
- `section-title` (20/28, 700)
- `card-title` (16/24, 700)
- `body` (14/20)
- `body-strong`
- `label` (14/20, 500)
- `caption` (12/16)
- `caption-strong` (12/16, 500) for pills and headers

Numbers in frames use `stat-large` and `stat`. Use tabular figures wherever digits line up.

**Layout.** The shell is a 64px icon rail (`rail-width`), a section nav, and one `surface` main panel with `radius-2xl`, inset 8px on `page`. Inside 24px side padding, every page sits in one page container (`PageContainer`, #5707). A wide page (any page with a list, table, queue, dashboard, report or member detail) fills the main panel. A reading page (a form and nothing else: create, edit, settings, account) stops at `content-max` (1040px), centred. On a window of 1760px or more, an open side panel keeps its 440px clear of the page. Every page follows the same anatomy:
1. The breadcrumb bar.
2. The page header: icon tile, H1, "Sample data" chip and one-line subtitle, over a hairline.
3. The summary frames.
4. The filter row.
5. The list with its pager.
6. The side panel for one record, sliding in from the right at `panel-width` with `shadow-panel`.

**Equal heights.** Frames that sit side by side in one row are always the same height (stretch). List cards on an overview page are a fixed `list-card-height` and show the newest whole rows only, then "View all".

**Borders, not shadows.** Separate things with 1px `line` borders and `radius-xl` corners. Only the side panel (`shadow-panel`), dialogs (`shadow-dialog`) and a selected segment (`shadow-selected`) cast shadows.

**Radii.**
- `radius-md` (8px): controls.
- `radius-xl` (12px): cards and tables.
- `radius-2xl` (14px): the main panel and big frames.
- `radius-pill`: pills and composition bars.

**States.**
- Disabled primary buttons use `ink-disabled` as the fill with white text and a not-allowed cursor.
- Invalid fields get a `danger` border plus a 1px ring of the same colour and a red helper line.
- Valid, checked fields get the same treatment in `accent`.
- Focus is a 2px solid `focus` outline with a 2px offset on every interactive element.

**Motion.** Expressive, from one set of tokens (#5709; founder decision, 7 Nov 2026): 120, 200, 280 and 360 ms, an enter curve, an exit curve and a gentle spring. From M2 the `motion` library runs panels, dialogs, sheets, the dock indicator, list enter and exit and route transitions on these tokens, with `MotionConfig reducedMotion="user"`; CSS stays for press, hover and colour. Animate transform and opacity, plus colour for a press or a hover; never layout or a shadow, and never hold back focus or a money answer. Under reduced motion every kit CSS utility is short and linear, and only `transition-ggc` stops movement, leaving a short fade. Tailwind's own `transition`, `transition-all` and `transition-transform` still slide, so they need `motion-reduce:transition-none`. See the Motion card.

## The money rules the UI must show

- **Missing orders are claimed with the partner only.** The partner pays GoGoCash, then the member can withdraw. The claim progress always shows that order. Nothing on a claim pays the member.
- **Goodwill goes through Rewards and compensation:** one member per reward, by member ID, with type, reason, reference, paid date and time, and the admin who gave it.
- **Confirming is one-way when it records an action.** A tick that records an action ("I filed this order in Involve Asia's Missing Conversion Tool") cannot be unticked. The record then shows only who did it and when: "Submitted by ploy.k · 13/10/2026 · 10:20". A tick that only unlocks a final button can be unticked until that button is pressed, and pressing the button is final. On Rewards and compensation, "I checked all 3 members, amounts and paid dates" unlocks "Give 3 rewards". On a Withdraw crypto payout, "I verified the exact tuple" unlocks "Confirm paid".
- **Freezing a wallet needs a reason and records the admin.** A frozen wallet shows a red crossed-wallet icon and a "Freeze" pill wherever a member is picked.

## Iconography

Inline SVG line icons on a 24×24 grid, stroke `currentColor` at 1.75–2px, round caps and joins, 16–20px on screen. They are drawn as simple paths (wallet, flag, gift, store, search, copy, download, close, calendar, clock, tick and cross circles). Icon-only buttons always have an `aria-label` and a matching `title`. Every name, its sizes and its rules are on the Icons card. No emoji, no icon fonts. There is no logo file: the mark is the green "GO" tile in the rail (36px, `radius-lg`, `accent` fill, `on-accent` text). Never redraw a partner's or bank's logo. Use their names in text.

## Where to look next

- `status-language.md`: every pill on Pages 1–6, with its meaning.
- `page-patterns.md`: the list page, the side panel, and the give-and-confirm flow.
- `widths-and-themes.md`: what changes at each window width and in each theme, and how both are checked.
- Each component card: its exact sizes and when to use it.
