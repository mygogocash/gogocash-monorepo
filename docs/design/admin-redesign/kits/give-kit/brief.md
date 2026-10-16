# Brief: "Give a reward" section, 3 layout options

> Historical: the brief for the three abandoned Give boards in `stopped/`. The approved Page 4 is `canvas/parts/R.html` (#3511): no Find member button, rewards paid on a set date and time, and the sample member IDs in `canvas/parts/helpers_d.js`. Don't build from this brief.

KIT = docs/design/admin-redesign/kits/give-kit (from the repo root)
PROJECT = docs/design/admin-redesign/canvas/project

## The ask

GoGoCash admin redesign, Page 4 "Rewards and compensation". The owner's words (verbatim):

> please re-design this section i want it to be info filling part on top > filled info at the bottom.
> so member and reward are counted as one info filling part.
> show me a couple design on artifact, with filling list.

Today the section has two separate cards, "1. Member" (Member ID + Find member, then a green lookup result) and
"2. Reward" (Type, Amount, Currency, Reason, Reference, Given by, Clear, Review reward). The owner wants:

- **ONE input part on top** that holds both the member field and the reward fields. No separate "1. Member" / "2. Reward" cards.
- **The filled info at the bottom**: a read-only list of everything entered plus what the member lookup found
  (the "filling list"). The board must show it **populated** (filled state), not empty.
- The actions (Clear, Review reward) sit at the bottom with the filled list, because that is what the admin checks
  before giving. "Review reward" opens a separate confirm step that already exists; it is not part of your board.

## Board format (standalone canvas board)

Write ONE self-contained file: `PROJECT/Give<X>.dc.html` (X = your option letter). Start from this skeleton exactly:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Give a reward: layout X</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,700&amp;display=swap" rel="stylesheet">
<style>
body{margin:0}
</style>
</helmet>
<div style="padding: 24px; background: #FFFFFF; font-family: 'DM Sans', system-ui, sans-serif; color: #1F2421; font-size: 14px; line-height: 20px; font-variant-numeric: tabular-nums; min-height: 100vh; box-sizing: border-box">
  <section aria-labelledby="give-title" style="max-width: 1040px; display: flex; flex-direction: column; gap: 16px">
    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
      <h2 id="give-title" style="margin: 0; font-size: 20px; line-height: 28px; font-weight: 700; flex: 1 1 auto">Give a reward</h2>
      <span style="font-size: 12px; line-height: 16px; color: #56605C; border: 1px dashed #C9D1CD; border-radius: 999px; padding: 2px 10px">Sample data</span>
    </div>
    <!-- your design here -->
  </section>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1120,"height":900}}'>
class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = { /* filled sample state */ };
  }

  renderVals() {
    const self = this;
    const st = this.state;
    // compute everything the template needs
    return { /* ... */ };
  }
}
</script>
</body>
</html>
```

### Template rules (the canvas runtime is strict)

- Only these template constructs exist:
  - `<sc-for list="{{x}}" as="y" hint-placeholder-count="3"> … </sc-for>`
  - `<sc-if value="{{flag}}" hint-placeholder-val="{{false}}"> … </sc-if>` (no else; use a second sc-if with the opposite flag)
  - `{{dotted.path}}` holes in text and attributes.
- NO expressions in holes: no `!`, `===`, ternaries, `+`, method calls, string concatenation, array indexes. Compute every value
  (including every colour, width, label and boolean) in `renderVals()` and pass it in.
- `sc-if` values must be real booleans (`true`/`false`), never strings, numbers or undefined.
- Every hole must resolve to a defined value (no `undefined`, no `null`, no plain objects). Strings must not contain "undefined"/"NaN".
- No `sc-for` inside `<select>`, `<table>` or `<svg>`. A select shows a single `<option>{{value}}</option>`.
  Build tables from divs with `role="table"`, `role="row"`, `role="columnheader"`, `role="cell"`.
- Events: `onClick="{{fn}}"`, `onChange="{{fn}}"`. Handlers are functions created in renderVals; `onChange` gets the event, read `e.target.value`.
  Boolean attributes work with booleans: `disabled="{{flag}}"`, `checked="{{flag}}"`, `aria-pressed="{{str}}"` (pass "true"/"false" strings for aria).
- All styles inline (`style="…"`). The helmet keeps ONLY the font link and `body{margin:0}`.
- Every `<button>`, `<input>`, `<select>` and `<textarea>` style must START with `font: inherit;`.
- Plain JavaScript only (no TypeScript, no imports, no external libraries). Keep it deterministic (no Date.now/Math.random).
- Set `"height"` in data-props to the measured page height (see Verify).

## Design tokens

- Font DM Sans. Base 14px/20px. Small 12px/16px. Card titles 16px/24px weight 700. Section title 20px/28px 700.
- Text #1F2421. Muted #56605C. Faint #6B7570. Borders #E6EAE8. Input borders #C9D1CD. Subtle background #F4F6F5.
- Accent #00805F: primary button background (white text, weight 500). Secondary buttons: white, border #E6EAE8, text #1F2421.
- Disabled primary: background #A9B4AF, white text, `cursor: not-allowed`.
- Green tint: background #F3FBF8, border #CDEBDF, text #006B52. Amber notice: background #FFFBF5, border #F6D9B8, text #7A3E00.
- Radius: cards 12px, inputs and buttons 8px, pills 999px. Inputs and buttons 40px high, input padding 0 12px.
- Mono font: `ui-monospace, Menlo, monospace`.
- Type pills (12px/16px, weight 500, padding 2px 8px): Prize bg #FBF3D5 fg #7A5B00; Giveaway bg #E7F6F0 fg #006B52; Compensation bg #F1ECFB fg #5B3FA8.
- Icons: inline 24×24 viewBox SVG paths, stroke="currentColor", stroke-width 1.75–2, fill none, `aria-hidden="true"`.

## Owner's standing design rules (must all hold)

1. Mock every part with realistic sample data shaped like real admin fields. No empty state as the main view.
2. Dates and times on one line as `dd/mm/yyyy · hh:mm`.
3. Mono font ONLY for IDs, account numbers, IPs and links (the Member ID is mono). Everything else in DM Sans.
4. Frames side by side in one row are always the same height (grid/flex with `align-items: stretch`).
5. Short stat labels sit on the same line as the number.
6. Sentence case for every title, label and button ("Give a reward", "Review reward", "Find member"). Never Title Case.
7. Light mode only. Plain, short English labels.
8. Accessible: every input has a visible `<label>`; icon-only buttons have `aria-label`; colour is never the only signal.
9. In any table or list of members, the member cell is the name in bold with the user ID under it (mono, 12px, #56605C) and a copy icon button (aria-label "Copy user ID"). A date-time cell is two lines: the date, then the time in 12px #6B7570.

## Business rules

- One member per reward, found by member ID. Each reward records: type (Giveaway / Prize / Compensation), amount, currency
  (THB for the Thailand market), a required reason, an optional reference, and the acting admin. "Given by" is read-only and
  is always the signed-in admin: `admin.ad (you)`.
- The reward goes into the member's wallet immediately, can be withdrawn right away, and can't be undone here.
- Missing orders are NOT paid here. They are claimed with the partner on Missing conversions (GoGoCash gets paid, then the member).
  Keep this visible as a short notice. Suggested text: "Rewards go into the member's wallet as soon as you give them and can be
  withdrawn right away. They can't be undone here. Missing orders are not paid here: claim them with the partner on Missing conversions."
- Type hints: "Giveaway: campaigns and live events. Prize: quest ranks and contests. Compensation: making up for a problem we caused."

## Sample data (use exactly)

- Member ID `66f1c2a9e4b07d3a1c5e8f20` → Member "Somchai Jaidee · somchai.p"; Market "Thailand (TH) · rewards in THB";
  Wallet "Not frozen · can receive rewards"; Given before "3 rewards · 250.00 THB (last 06/10/2026 · 14:10)".
- Type Giveaway · Amount 30.00 · Currency THB · Reason "LINE OA birthday giveaway winner" · Reference "Campaign LINE-1014" · Given by "admin.ad (you)".
- Extra members (option C only, and as lookup entries for any option that wants them):
  - `66f1c2a9e4b07d3a1c5e8f31` → "Mali Thongdee · mali.t", Thailand (TH), Not frozen, Given before "3 rewards · 170.00 THB (last 12/10/2026 · 19:05)".
  - `66f1c2a9e4b07d3a1c5e8f47` → "Anan Kaewmanee · anan.k", Thailand (TH), Not frozen, Given before "3 rewards · 100.00 THB (last 18/08/2026 · 20:15)".
- Amounts always shown with two decimals and the currency: "30.00 THB".

## Interactivity (all options)

- Inputs are controlled: `value` from state, `onChange` writes state. The filled list re-renders live from state
  (typing a new reason changes the filled list immediately).
- The initial state is the FILLED sample state (this is what the board shows).
- "Clear" empties the reward fields and the member (placeholders show). The filled list then shows a muted "Not filled yet" per row
  (or the option's equivalent) — a secondary state, not the default.
- "Find member" looks the ID up in a small map of the sample members; an unknown ID shows a short inline error ("No member with this ID").
- "Review reward" is the primary button. It is disabled (disabled style) until: a member is found, a type is chosen, the amount is a number above 0,
  and the reason is not empty. Its handler can be a no-op in this board.

## Verify (required before you finish)

Run from KIT:

1. `node KIT/check_any.js PROJECT/Give<X>.dc.html '<views-json>'` must end with `problem count 0`.
   views-json is a JSON array of `{"state": {...}}` patches applied over your initial state, e.g.
   `'[{}, {"state": {"memberId": "", "found": false, "reason": ""}}]'` — include the filled state, the cleared state, and any other state you add.
2. `KIT/shot.sh PROJECT/Give<X>.dc.html give<x>` (and e.g. `KIT/shot.sh PROJECT/Give<X>.dc.html give<x>-cleared '{"state":{...}}'`).
   It prints `docH=` and writes `KIT/out/give<x>.png`. Open the PNG with the Read tool and LOOK at it. Fix wrapping, overflow,
   misalignment, unequal heights in a row, cramped or cut text, anything that does not look like a polished admin product.
   Re-shoot after each fix.
3. Put the final filled-state docH into data-props `"height"`.

Only write `PROJECT/Give<X>.dc.html` and files under `KIT/out/` named `give<x>*`. Do not edit any other file, do not run git,
do not publish anything. Sample data only.
