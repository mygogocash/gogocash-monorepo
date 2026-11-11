# CommandPalette

The admin frame's command palette (#5796): Cmd+K, Ctrl+K or the top search box (below 640px, the bar's search icon) opens it over any redesigned page. The admin jumps to any page their role can open, finds a member by name, email or phone, finds a record by order number or ID, and reopens a record they opened before, without leaving the page they are on. Typed text that no page name matches (an ID, an email, a phone number or an order number) still offers Find linked records, last, as the top search box did (#4354). When nothing has been moved, an exact ID keeps that option active after lookup results land, so Enter still opens Find linked records. A name's first result stays the default.

Slice 1 is the shell and the page jumps. Slice 2 is the member and record lookup: the API half is `POST /admin/lookup` (#5816) and the palette draws its results (slice 2b). Slice 3 is Recent (#6043).

## When to use

- Only in the redesigned frame (`AdminFrame`), which mounts it once. Pages never draw their own. With the `frame` piece off, the classic frame is served and no palette opens.

## What it lists

- The pages the menu offers this admin, by the menu's own rule (`visibleFrameSections`), in menu order. A page the menu hides from a role is never offered.
- Each option is the page's name, described by its place in the menu ("Money › Money out"); an untitled group, or one named like its section, adds nothing, as in the breadcrumb.
- Typing narrows the list to the pages that hold every typed word, in any case and any order, in their name or their place. A name that starts with what was typed comes first, then a name that holds every word, then a page found by its section or group.
- Results from the lookup (below), after the pages: members first, then records, each in the order the server sent them (members newest account first, records newest first), at most 10 of each.
- With text typed, and for a role that can open Find linked records, the last option is "Find linked records for “…”", described as "A whole ID, email, phone number or order number". Enter opens Find linked records with it (spaces at either end dropped) when that option is active. An exact ID (24 hex characters, or a tap ID) keeps it active until the admin moves, even after a matching record is listed above it. Any other text makes the first option active, so a name's first result opens on Enter until the admin moves. Only an exact ID goes in the address (`?q=`); an email, phone number, name or order number is handed to the page in memory (`?ref=`), so it never sits in the address bar.
- With the box empty, Recent (slice 3): up to 10 record IDs this admin opened from the palette in this browser, newest first, ahead of the pages, each described "Opened in this browser". Enter checks the record still opens, then opens Find linked records for its ID. The list is this browser's, per admin, holds IDs only (24 hex characters, never an order number, which may be a phone number) and goes at sign-out.

## Member and record lookup (slice 2b)

Typed text that is worth a lookup is asked of `POST /admin/lookup` (`lookupMembersAndRecords`), after it has rested for 250 ms. A word still being composed is not asked until the input method commits it; the box still shows the uncommitted word, and page matching uses it.

- **Who asks.** Only an admin whose menu holds every screen a result opens: GoGoCash users, Conversion lists, Withdraw requests and Missing conversions (`mayLookUp`, read off the same `sections` the menu draws). The API admits a custom role only when it holds the read permission of each of those four screens, and the menu hides each screen from a role without its permission, so this is the API's own rule with no copy of it here. Every built-in role holds all four. For any other role no request is sent, ever, and the palette lists pages only.
- **What is asked.** The trimmed text, 3 to 120 characters with no control character: the server's own rule (`ADMIN_V2_LOOKUP_QUERY_PATTERN`), so the palette never sends what the API would refuse with a 400. It travels in the POST body only, never in an address or a query string.
- **Cancelling.** Typing on cancels the request in flight (`AbortController`) and an answer is drawn only for the text and attempt it was asked for, so a late answer for old text is never shown. Closing the palette cancels the wait and the request. The shared client turns a cancel into its generic "couldn't reach the server" error, so a cancel is judged by the hook's own signal, never by the error.
- **A member row.** The name (the username; the member ID when the account has none), then "Member", the masked email, the masked phone, the market and the status ("Active", "Disabled"), each only when the server sent it. Enter opens the member hub (`/withdraw/<member ID>`, by the hub's own address builder).
- **A record row.** The order number (the record ID when it has none), then its kind ("Conversion", "Withdrawal", "Missing conversion"), the shop, the status as stored, the market and the time (`dd/mm/yyyy · hh:mm`, in the viewer's zone, as every kit time is). Enter opens the record's own screen by IDs alone: a partner record opens Conversions filtered to it, a claim opens Missing conversions with it open (the addresses Find linked records uses), and a payout opens its owner's Withdrawals in the member hub (`/withdraw/<owner ID>?section=withdrawals`), or the Withdrawals list when the owner is not known. A payout does not open `/withdraw/<payout ID>`, which Find linked records still does: that route is the member hub, which reads user IDs only and answers any other ID "User not found", and the Withdraw list opens a request only when its row is on the page it loaded.
- **Only the server's fields.** A row shows what the server sent, masked as it came. The email and phone are masked by the API and are never unmasked, no field is added, and a field the contract does not name is never read. A record of a kind this build does not know is left out, not guessed at.
- **Opening a row** writes nothing but the row's ID to Recent, and only when it is 24 hex characters: a name, an order number or a digit-only record ID is dropped by the store itself.

### States

The pages and Find linked records stay usable in every state.

- **Loading.** From the first typed character that is worth a lookup: two grey lines under the list, read as "Searching members and records" (`role="status"`). The listbox is not marked busy: it still holds the pages, which stay usable. No row of earlier text is shown for new text, so Enter never opens a row that no longer matches what is in the box.
- **Nothing found.** "No member or record matches." under the list. The live region says "No members or records match."
- **More than shown.** "More match than are shown. Type more to narrow the list."
- **Order numbers.** "Order numbers cannot be searched right now." when the server could not run that read and found no record.
- **A failure.** The error kit's `ErrorLine`, read wording, kept on the page and handed the error as it came: the server's own words and the support code ("Could not load. The server had a problem." and the server's words, "HTTP 500"), never a toast and never a sentence about saving. A 5xx or no answer offers Try again, which focuses the combobox and then asks again, so typing goes on after the line goes. A 403 is the grey refusal line in the server's words with no Try again, and no more lookups go out while the palette is open. A 429 counts down from `Retry-After` (30 s when there is none) and asks again on its own for the text then in the box, and no other lookup goes out meanwhile; the line stays, even when the text is cleared, so the countdown can finish.

## What is kept

Nothing a person typed and nothing a result shows is written anywhere. The text and the answer live in the palette's state and go when it closes: there is no cache, no storage and no log of them. The text goes in a POST body, never an address. An opened row's address holds its ID alone, and the router gets no state beside it. The only thing written to the browser is Recent's IDs. The combobox, the names, the masked emails and phones and the order numbers are marked `data-personal`, so "Copy for AI" removes them from a report. `CommandPalette.lookup.test.tsx` plants an email, a name, a masked email and phone, an order number and a shop name, opens each kind of row, and fails when any of them reaches an address, the history entry, local or session storage, a cookie or a console line.

## Anatomy and sizes

- The kit Dialog's `palette` placement at 640px: below 640px the whole window, from 640px a centred box 12% down the window, at most 560px tall.
- Title: "Find a page or record", or "Find a page" for a role that cannot open Find linked records. Close icon "Close" (44px below 640px).
- Combobox: 36px, the top search's look (hairline border, `field` fill, the 16px search icon). Placeholder "Type a page name or an ID" (or "Type a page name").
- Options: 44px rows, the 18px icon (a page's own; user, receipt, wallet or flag for a member, a conversion, a payout or a claim), the name in `body` 500 and the second line in `caption` `ink-muted` under it. The active option takes the menu's current-page look: `accent-soft` fill, `accent-strong` text, `accent` icon. Only the list scrolls; the active option is kept in view.
- Under the list, pinned while the list scrolls: the loading lines, the notes and the error kit's line, all in `caption` `ink-muted` or the kit's own looks.
- Nothing matches (a role with no record search): StateBlock's empty state, "No page matches “…”" and "Check the spelling, or find the page in the menu."

## Keyboard and screen readers

- The combobox keeps focus (`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`, `aria-controls` on the listbox) and names the active option with `aria-activedescendant`; the active option is `aria-selected="true"`. The listbox is named "Pages", "Recent records and pages", or "Pages, members and records" once results are in it.
- Down and Up move the active option and wrap at either end; Home and End go to the first and the last; Enter opens it. The order is pages, then results (members, then records), then Find linked records last. Typing makes the first option active again, except an exact ID, which keeps Find linked records active until the admin moves. The option the admin moved to stays the active one by identity, so results landing above it never change what Enter opens. Enter that confirms a word being composed (Vietnamese, Japanese input) opens nothing, and the lookup is not asked until that word is committed.
- A polite live region (`role="status"`, `aria-live="polite"`) says how many pages match, then how many members and records the lookup found ("2 pages match. 1 member and 2 records found. Find linked records is last."). A failure is the error kit's own line (an alert, or a status for a wait).
- Tab stays inside (the combobox, Close and the error kit's buttons when it draws a line). Escape, Close or a press beside it close it with focus back on the opener (the top search box, the phone bar's search icon, or the control that had focus when Cmd+K was pressed; the page when nothing had focus).
- Opening a page, a result or Find linked records closes it and puts focus on the page (`main`, focusable for that one move), since the page changes under it. A press on an option never takes focus off the combobox first.
- Cmd+K and Ctrl+K: Shift or Alt with them does nothing. The key that types "k" opens it on any layout; on a layout that types no Latin letter there (Thai), the physical K key does. While the palette is open the shortcut keeps it open; while another dialog or a section sheet is open it opens nothing over it. The frame keeps the shortcut from the browser on every redesigned page.
- The palette belongs to the page it was opened on: a path change (Back, Forward) closes it.
- The top search box, which is the palette's door, waits for an input method (Japanese, Vietnamese) to finish a word before it opens the palette, and opens it with the whole word (`compositionend`). Keys that steer the method (its candidate list, the Enter that confirms a word) are the method's.

## Source

- Card #5796 (founder decision, 7 Nov 2026; UX/UI review finding P1-4). Code: `apps/admin/src/redesign/frame/CommandPalette.tsx`, `commandPaletteModel.ts` (pages and the shortcut), `paletteLookupModel.ts` (who may ask, the query rule, the rows and their words), `usePaletteLookup.ts` (the request), `recentPaletteRecords.ts` (Recent), the shortcut in `AdminFrame.tsx`, the door in `FrameTopBar.tsx`, and the client `lookupMembersAndRecords` in `apps/admin/src/lib/api/adminV2SharedApi.ts`. The contract is `packages/contracts/src/admin-v2-shared.ts` (`AdminV2LookupResponse`).
