# Page patterns

## The list page

1. **Breadcrumb bar.** Section › page, in `ink-faint`, with the current page in `ink` (500). On the right: global search (with a ⌘K hint) and the account button.
2. **Page header.**
   - A 40px icon tile (`radius-lg`, a soft tint with its matching ink), then the H1 (`page-title`), then the dashed "Sample data" chip on mocks.
   - Under them, one subtitle sentence in `ink-muted` that states the page's rule. For example: "Send each one to the partner. The member is paid only after the partner pays GoGoCash for the order."
   - A `line` hairline closes the header.
3. **Summary frames** (SummaryFrames).
   - Row 1: big frames with a number, unit and a short breakdown on one line, plus a composition bar.
   - Row 2: small frames, one per state, each a toggle that filters the list.
   - Frames in a row share one height.
4. **The list** (DataTable).
   - Title (`card-title`) with a count chip ("10 of 32"), a one-line description, the range toggle on the right (7D / 30D / 90D / All).
   - The FilterBar: up to three labelled selects, a wide search box and "More filters".
   - The table: first column is the date (date over time), then the member (MemberCell), then the things that identify the record, the amount, the status pill, and one row action.
   - The pager: "Show 10", "Showing 1 to 10 of 32 results", Previous / Page / Next.
5. **No empty main view.** Draft every section filled with sample data shaped like the real fields. An empty state is an extra board, never the default.

## The side panel (one record)

- Opens from the row action (Review for records waiting on the admin, View for the rest). The row stays highlighted in `accent-tint`.
- Header: title "Brand · amount", status pill, "Filed dd/mm/yyyy · hh:mm" in `caption`, close button.
- Body sections, in this order, each a `card-title` over a bordered block:
  - **Progress** (ProgressSteps).
  - **Details** (KeyValueList, copy buttons only on IDs and amounts).
  - **The action** (TickConfirm), only when the admin can act.
  - **Partner's answer.**
  - **Member.**
  - **Tracking.**
  - **Admin notes** (NotesTimeline, the add box under the heading).
- No notices that repeat what the progress or details already say.
- Below 768px the panel opens as a full-screen sheet with Back in place of the close button. The list behind it is inert; Back and Escape close it and focus returns to the row (#5707 S10, the DetailPanel card). Open one panel at a time: when a page has two openers (Admin users' Invite and Change countries), opening one closes the other but keeps what was typed in it until it opens again, and while one panel's write runs the other's opener is off. An answer for another record that lands in the list sits inert under the sheet, so show it in the open panel or at the body too.

## Give and confirm (Rewards and compensation)

1. **One settings frame.** Rows that each fill the width:
   - Row 1: Member ID.
   - Row 2: Type (as wide as Currency) and Reference.
   - Row 3: Currency, Amount, Paid date and Paid time.
   - Row 4: Reason, Given by (read-only, the signed-in admin), then Clear and the primary action.
2. **The Member ID checks itself** once it holds 24 characters. Found shows a green tick and "username · country" (the username is the name, D3). Not found shows a red cross. A frozen wallet shows the red crossed wallet and the Freeze pill. The primary action stays off until everything is valid. An ID already in the list shows a red cross and "<username> is already in the list below".
3. **Each review adds a card** to "Ready to give" (ReviewCard). The ID clears and the other settings stay for the next member.
4. **Under the cards, one row:** the tick box, "Clear list" and "Give N rewards". The tick can be unticked until Give is pressed, and it resets whenever the list changes. Pressing Give is final.
5. **After giving:**
   - A green confirmation (Notice) leads the section.
   - The rules notice stays.
   - The new rows sit on top of the history.
   - The summary frames update.

## Ticks that confirm an action

A tick box confirms one step. What the tick does decides the rule:

- **A tick that records an action is one-way.** Missing conversions: "I filed this order in <partner>'s Missing Conversion Tool". Once ticked it cannot be unticked. It becomes the record line, "Submitted by <admin> · dd/mm/yyyy · hh:mm", and no untick or undo control is shown.
- **A tick that only unlocks a final button can be unticked until that button is pressed.** Rewards and compensation: "I checked all N members, amounts and paid dates" unlocks "Give N rewards". Withdraw crypto payout: "I verified the exact tuple" unlocks "Confirm paid". Pressing the button is final.
