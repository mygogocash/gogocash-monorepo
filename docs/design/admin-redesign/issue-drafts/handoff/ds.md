## What

The admin design guide, built from the approved Pages 1–5: https://claude.ai/artifact/LjG4uiiGpcpJxk2RznLuN3 (private until the founder shares it).

- `tokens.json`: 41 colours (light and dark), DM Sans type scale (page-title 28/36, section-title 20/28, card-title 16/24, body 14/20, caption 12/16 and others), spacing, radius, shadow and size tokens.
- Brand book (`README.md`): voice, casing, data formats, colour and type rules, the money rules the UI must show, iconography.
- `status-language.md`: every status pill on Pages 1–5, with its colours and meaning. The Page 6 (Brands) pills are in their own section, marked as a draft.
- `page-patterns.md`: the list page, the side panel, and the give-and-confirm flow.
- 20 component cards, each with a README (when to use, what you provide, sizes, states, do and don't) and a live preview: AdminShell, PageHeader, DetailPanel, Notice, DataTable, MemberCell, DateTimeCell, IdCopy, StatusPill, SummaryFrames, ProgressSteps, KeyValueList, Button, FormField, FilterBar, RangeToggle, TickConfirm, ReviewCard, NotesTimeline, ProofPhoto.

Contrast fixes the founder approved on 15 Oct: `ink-faint` #626c67 and `warning` #a35300, so captions and the "Needs review" pill pass 4.5:1.

## To build

1. Register the tokens in `apps/admin` (design-set, control-system and dark-pairs lint gates) and update the design-set and control-system baselines.
2. Build the shared admin components from the cards, then use them page by page.

## Open questions for the founder (found while reviewing the cards)

- The global search placeholder "Search members, orders, partners" is cut off in the 300px box. Shorten it or widen the box to about 330px.
- The search input has `outline: none`, which hides the keyboard focus ring. The build should keep the 2px focus ring.
- "Needs review" pill: the guide follows Page 1 (a bordered amber chip, with the warning icon in its own column). Confirm.
- "Expired" pill: the Page 2 panel draws `#EEF1EF`, not `subtle` `#F4F6F5`. Confirm one.
- "Pending" pill: Page 1 draws it white with a border; Pages 2 and the panel use the amber fill. Confirm one.
- Admin role word: "ploy.k · Approver" or "ploy.k · Admin". Both appear.
- Rejected and Frozen colours: Pages 2 and 3 draw them as `#C2410C` on `#FDEDE6` (the `danger` colour on an off-token fill). Page 5, Page 6 and the Freeze pill on Page 4 use `danger-strong` on `danger-soft`. Confirm one.
- Returned pill: Page 2 draws `ink` on `line`; Page 3's withdrawal rows draw `info` (blue). Confirm one.
- Unverified pill: Page 1 draws `warning` on `warning-soft`; Page 3's contact rows draw `ink-muted` on `subtle`. Confirm one.
- Page 3 conversion types: GoGoQuest is drawn in `info`, a state colour, on a type. Confirm it. Referral uses `plus`, the GoGoPass Plus colour. Confirm a reward type may share it.
- Still to add as cards: tabs, row checkboxes and bulk action bar, the attach-payment-slip drop area, the decision radio list, the score history chart, the invite QR card, and the Page 6 pieces once Brands is approved.

Part of #3506.
