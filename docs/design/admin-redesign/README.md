# Admin redesign

The October 2026 admin redesign, designed page by page with the founder on 14 and 15 October 2026. This folder holds the design source so the team can build and keep changing the pages. Tracking epic: #3506.

## Links

These are private until the founder shares them from each page's Share menu.

- Design canvas, with every page as clickable boards: https://claude.ai/artifact/AFMbnMRy8Kqwer5f3cDVFK
- Design guide, with tokens, rules and component cards: https://claude.ai/artifact/LjG4uiiGpcpJxk2RznLuN3

## Tickets

| Ticket | What | Status |
|---|---|---|
| #3507 | Design guide: tokens and shared components | First version published |
| #3508 | Page 1 · Admin shell and Withdraw queue | Approved |
| #3509 | Page 2 · Withdraw overview, list and detail panel | Approved |
| #3510 | Page 3 · Member profile (layout C) | Approved |
| #3511 | Page 4 · Rewards and compensation | Approved |
| #3512 | Page 5 · Missing conversions | Approved |
| #3513 | Page 6 · Brands | Draft, in review by the teammate who owns the redesign |

Backend gaps found while designing: #3473, #3477 to #3484, and #3502 to #3504.

## What is in this folder

| Path | What |
|---|---|
| `canvas/parts/` | Source of the seven generated boards. Shared pieces: `shell.html`, `header.html`, `blocks.html`, `blocks_d.html`, `common.js` and `helpers_d.js`. One file per page: `C` member profile, `R` rewards, `I` member ID check, `F` frame compare, `M` missing conversions, `BR` brands, `BS` brands states. `A`, `B` and `D` are superseded member layouts. `build_member.py` no longer builds them, so they do not rebuild MemberA, MemberB or MemberD. |
| `canvas/build_member.py` | Builds the seven boards from `canvas/parts/` into `canvas/project/`. Run it from `canvas/` as `python3 build_member.py .`. |
| `canvas/gen/score_filters.py` | Builds the three unpublished score-filter boards, ScoreFilterA, B and C. Run it from `canvas/` as `python3 gen/score_filters.py .`. |
| `canvas/project/` | Every board file, and `canvas.json`, which sets each board's size, position and title on the canvas. `sample-transfer-slip.jpg` is the anonymised slip the boards show. Only the seven boards above and the three ScoreFilter boards are generated. The others are edited directly. That includes Pages 1 and 2, the detail panel stages, the General information layouts (GenInfoA, B and C), the frame, filter and amount choices, and the wrapper boards. Boards that are not in `canvas.json` are not on the canvas. They are kept for the record, so ask before you delete one. |
| `design-system/project/` | The design guide's files: `README.md` (the guide's written rules for voice, casing, colour and layout), `status-language.md`, `page-patterns.md`, `tokens.json` and `tokens.css`, `design-system.json`, `components/bundle.css` (the base styles and the DM Sans import), and one folder per component card, each with a `preview.html`. |
| `discovery/` | `brands-discovery.json` and `mc-discovery.json`: what the current admin and API do for Brands and Missing conversions, with fields, states and gaps. |
| `issue-drafts/` | The bodies of the filed tickets. `handoff/` holds the epic (#3506), the design guide (#3507), the six page tickets (#3508 to #3513), and the Swagger example values for claim attach (#3516). `member-page/` holds the backend gaps for the member page (#3477 to #3484), and its `.meta.json` files hold the titles and labels. `pages-4-5/` holds the backend gaps for Rewards and Missing conversions (#3502 to #3504). |
| `kits/give-kit/` | `check_any.js` checks a board's template and views. `render_any.js` renders a board to static HTML. `shot.sh` screenshots a board 1120 px wide. `brief.md` is the historical brief for the abandoned Give boards, and `stopped/` keeps those three boards. |
| `kits/brands-kit/` | `shot.sh` screenshots a board 1440 px wide, or the width you pass as the fourth argument. It uses `give-kit/render_any.js`. |
| `kits/ds-kit/` | `preview.sh` renders one design guide card in light and dark. `brief.md` is the brief for the cards, and `slip.jpg` is the sample slip they use. |
| `kits/sync-heights.mjs` | Measures every board on the canvas and compares it with its recorded height. `--write` sets the heights. |
| `kits/reviewC-scripts/` | Superseded checkers and renderers from the first Page 3 review. Kept for the record. |
| `.gitignore` | Ignores `kits/*/out/`, where the screenshot kits write their output. Each screenshot kit creates that folder when it runs. |

## Read a board without canvas access

The boards load `./support.js`, the design canvas runtime. That file is not in this folder, so a board only runs on the canvas. Without canvas access, render the board statically. From `canvas/`:

- Screenshot it with a kit, then open `../kits/<kit>/out/<name>.png`, or the `.html` beside it.
- Or render one view to HTML with `node ../kits/give-kit/render_any.js project/Brands.dc.html '{"props":{"startView":"edit"}}' ../kits/give-kit/out/brands-edit.html`, then open that file in Chrome.

The kits take their screenshots with Google Chrome at `/Applications/Google Chrome.app`. Set `CHROME` to another browser binary, for example `/Applications/Chromium.app/Contents/MacOS/Chromium`. A static render shows one view at a time, and it does not run clicks. On the canvas, `/_blob/…` images are the sample slip. The static render shows `canvas/project/sample-transfer-slip.jpg` in their place.

## Change a page

From the repo root:

```bash
cd docs/design/admin-redesign/canvas
python3 build_member.py .
node ../kits/give-kit/check_any.js project/Brands.dc.html
../kits/brands-kit/shot.sh project/Brands.dc.html brands-list '{"props":{"startView":"list"}}'
node ../kits/sync-heights.mjs
```

- Edit the parts for the seven generated boards. A change made in a generated board file is lost on the next build.
- `check_any.js` without a views argument checks the empty view and every option of every enum prop. A good board prints `problem count 0` and exits 0. It exits 1 when it finds a problem: an undefined hole, an unbalanced tag, a boolean printed as text, or a view that names a prop the board does not declare. To check some views only, pass them as JSON, for example `'[{"props":{"startView":"edit"}}]'`.
- Pass `aria-*` values as the strings `'true'` and `'false'`, not as booleans. The checker reports booleans in attributes that are not HTML boolean attributes such as `checked` or `disabled`.
- `shot.sh` writes `kits/<kit>/out/<name>.png` and `<name>.html`, and prints the document height as `docH`. `ds-kit/preview.sh <Card>` writes `<Card>-light.png` and `<Card>-dark.png` for one design guide card.

## Set the heights

A board's height on the canvas must be at least its rendered height. `sync-heights.mjs` measures every board at its canvas width and prints the recorded height next to the measured one. Pass `--only=Brands,BrandsEdit` to measure some boards. It needs network access, so that DM Sans loads.

Use `--write --grow` to raise the boards that are taller than recorded. Shrink a board only after looking at it: a board with an open side panel can measure shorter than it needs, because the panel scrolls inside it. The approved boards keep some heights larger than the measured page for that reason.

A state board such as `BrandsEdit.dc.html` only imports another board:

```html
<dc-import name="Brands" start-view="edit" hint-size="100%,3311px"></dc-import>
```

It draws nothing on its own, so `shot.sh` on the state board prints a small height. The tool measures the imported board in that view. If you shoot by hand, shoot the imported board: `../kits/brands-kit/shot.sh project/Brands.dc.html brands-edit '{"props":{"startView":"edit"}}'`. The detail panel boards pass `stage` instead, for example `{"props":{"stage":"reject"}}` on `Panel.dc.html`. `RewardsDone.dc.html` passes `start-step="done"`.

In your own clone, run `node ../kits/sync-heights.mjs --only=<the boards you changed> --write --grow` from `canvas/` to set the heights. It sets:

- `$preview` in the board. For the seven generated boards it sets `$preview` in `canvas/parts/<X>.html` and rebuilds them, so the change is not lost.
- The `hint-size` height of a wrapper board.
- `h` in `canvas/project/canvas.json`.

Review the diff, then run `sync-heights` again. The boards you changed should say `same`. A board that keeps a larger height on purpose shows a negative `differs by`; leave it. Several approved panel and long-form boards do.

## Publish

Publish from a Claude session that has edit access to each artifact. Ask the founder for access first.

- Canvas: publish the changed boards in `canvas/project/`, and `canvas.json`, to https://claude.ai/artifact/AFMbnMRy8Kqwer5f3cDVFK. Update that artifact in place. Check and measure the boards first.
- Design guide: when you change a file under `design-system/project/`, preview each changed card with `kits/ds-kit/preview.sh <Card>` from this folder. Then publish the changed files to https://claude.ai/artifact/LjG4uiiGpcpJxk2RznLuN3. Update that artifact in place.

## Rules the founder set

See the epic, and the design guide's `README.md`, `status-language.md` and `page-patterns.md`.

Use sample data only:

- example.com emails
- documentation IP ranges
- the sample members
- the anonymised slip

Never put a real document, order, conversion or member on the canvas.

## Not kept here

- The founder's original bank slip. Only the anonymised copy is used.
- Screenshots. Rebuild them with the kits.
