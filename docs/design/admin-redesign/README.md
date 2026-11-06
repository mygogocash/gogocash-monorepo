# Admin redesign

The October 2026 admin redesign, designed tab by tab with the founder. Tabs 1 to 7 were approved on 23 October 2026; tab 8 is still being designed. This folder holds the design source the team builds the pages from. The admin's redesign kit (`apps/admin/src/redesign/ui/`) follows its guide and tokens, and each redesigned page ships behind its `NEXT_PUBLIC_ADMIN_DESIGN_MIX` piece. The app uses nothing here.

## Links

Private until the founder shares it from the page's Share menu.

- Design canvas, with every page as clickable boards: https://claude.ai/artifact/E3iimd6FLVMSHeACinGejf

The GGC V2 repo (`mygogocash/gogocash-v2`, `docs/design/admin-redesign/`) keeps an older copy from 14 to 20 October, with the design guide, the discovery notes and the filed ticket drafts. The boards here replace its boards.

## Tabs

Tabs 1 to 7 are approved. Tab 8 has its first three pages approved (8A to 8C) and more stages to come. A letter after the page number is another stage or mode of the same page.

| Tab | Boards |
| --- | --- |
| 1 · Admin frame | `Main` (light mode), `Ink` (dark mode) |
| 2 · Withdraw | `Option2` (overview), `Option2Pending`, and the detail panel stages `Panel`, `PanelConfirm`, `PanelReject`, `PanelAsk`, `PanelAwaiting`, `PanelCrypto`, `PanelApproved`, `PanelPaid`, `PanelRejected`, `PanelReturned`, `PanelExpired` |
| 3 · Member profile | `MemberC` and its sub-pages `MemberCProfile`, `MemberCProfileEdit`, `MemberCBenefits`, `MemberCConversions`, `MemberCWithdrawals`, `MemberCActivity`, `MemberCLogin`, `MemberCReferrals`, `MemberCDelete` |
| 4 · Rewards | `Rewards`, `RewardsDone`, `RewardsIdCheck` |
| 5 · Missing conversions | `Missing` (claims list) and the claim stages `MissingReview`, `MissingPhoto`, `MissingTracking`, `MissingSubmitted`, `MissingApproved`, `MissingPaid`, `MissingRejected` |
| 6 · Brands | `Brands` (list), `BrandsStates`, the brand page `BrandsPage`, `BrandsInfoEdit`, `BrandsReview`, `BrandsOff`, the program page `BrandsProgram`, `BrandsEdit`, `BrandsProgramUpsize`, and Create brand `BrandsCreate`, `BrandsCreateInfo`, `BrandsCreateJoined`, `BrandsCreateUsed`, `BrandsCreateNew`, `BrandsCreateNewAll` |
| 7 · Platform dashboard | `Dashboard`, `DashboardOpen`, `DashboardCountry` |
| 8 · Fee structure | `Fee` (overview), `FeeCashEdit` (cashback fee on edit mode), `FeeWdEdit` (withdrawal fee on edit mode). Their side bar shows a draft of the regrouped menu, which is still being designed. |

## What is in this folder

| Path | What |
| --- | --- |
| `canvas/project/canvas.json` | The canvas: its tabs, each board's title, size and position, and the notes on each tab. Each tab's note records what was decided and when. |
| `canvas/project/<Page>.dc.html` | One component per page (for example `Brands.dc.html`), holding the markup and the sample data for every stage of that page. |
| `canvas/project/<Page><Stage>.dc.html` | Small wrapper boards that open a page component at one stage, through `<dc-import name="…" start-view="…">`. |
| `canvas/project/ds/ggcadmin/tokens.json` | The design tokens the boards use. |
| `canvas/project/assets/` | The images the boards show: the anonymised sample transfer slip, the Shopee sample logo and cover, and the GoGoCash logo. |

All member names, emails, phone numbers and IDs on the boards are made-up sample data.

## Server work still needed

The design shows some things the server and app cannot do yet. They are to be filed as tickets on this repo. For Brands:

- Matching a pasted link with existing brands per country, and the duplicate-brand check on Create new.
- Telling when the exact link was added before.
- Filling the campaign info from a pasted link (#3890).
- Joining a link to a brand in a new country, with undo.
- Upsize statuses Live and Scheduled, and upsize by product type.
- The two automatic brand card tags: Grab Coupon while a discount code is live, Extra cashback while an upsize runs.
- Edit and Edit upsize event each opening only their own part of the program page.
- Taglines and product type descriptions shown to members.
- Cash product lines paying members 70% after the fee.

For Fee structure:

- Recording every fee change (who, when, old value to new value) for the Change history section. The server keeps only the current values today.
- The cashback max caps are stored but nothing reads them, so the design leaves them out.
