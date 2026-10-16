# Notice

Full-width text banners for one message: an amber notice for a rule the admin must not miss, and a green confirmation for what has just happened.

## When to use

- Amber rule notice: a rule the admin must not miss where money moves. Examples: the rules above the give form on Rewards and compensation, and "Unverified email or phone changes will not be saved" on the member profile.
- Amber claim notice: a claim that has nothing to send, such as no tracking before the purchase.
- Green confirmation: right after an action, to say what happened and who did it. It leads its section, above the rules notice.
- Not for a field error. An invalid field shows its own danger border and a red helper line.
- Not for a notice that asks for row actions, such as the approve or reject table in the member profile drafts. That is a separate block.

## What you provide

- `text`: the message, in sentence case. The source passes it as `bannerText`.
- `tone`: `rule` (amber) or `confirmation` (green). The source passes the colours as `bannerBg`, `bannerLine` and `bannerFg`.
- For confirmations, the page builds the text from the result (`doneText`). After a give of rewards that are scheduled, the text reads, for example: "Given. 3 rewards (90.00 THB) are scheduled for 20/10/2026 · 10:00 and go into the wallets then. Logged as given by admin.ad." The source also has a form for rewards paid now ("are in the members' wallets now") and one for several paid dates.

## Anatomy and sizes

- One block, full width of its column. Padding 10px 14px, 1px border, `radius-lg` (10px). Text is `body` (14/20). No icon, title or button.
- Amber rule notice: `notice` fill, `notice-line` border, `notice-ink` text.
- Green confirmation: `accent-tint` fill, `accent-tint-line` border, `accent-strong` text.
- In the card, stacked banners sit 12px apart. The page sets the spacing around them.

## States

- Rule (amber): always shown above the give form on Rewards and compensation. It stays on the page after a give.
- Claim (amber): shown on a claim with nothing to send, when no tracking was found before the purchase.
- Confirmation (green), after a give: leads the section. The rules notice stays below it.
- Confirmation (green), on a sent claim: "Submitted by ploy.k · 13/10/2026 · 10:20" in the claim panel.

## Do / Don't

- Do write a confirmation in the past tense and say who did it, for example "Logged as given by admin.ad."
- Do keep the rules notice on the page after a give. A confirmation sits above it and does not replace it.
- Don't repeat what the progress steps, the details or the summary frames already say. Say what it means for the admin, for example "there is nothing to send."
- Don't add an icon, emoji, title or button to a banner. The banners are text only.
- Don't use red for a banner. Red is for errors and frozen wallets.

## Source

- `parts/blocks_d.html`: `isBanner`, the text banner (padding 10px 14px, 1px border, radius 10px, fill and text from `bannerBg`, `bannerLine` and `bannerFg`).
- `parts/R.html`: `RULES` (the amber rules text), `doneText` (the green "Given." confirmation) and `GREEN` (the confirmation colours).
- `parts/M.html`: the green "Submitted by" banner and the amber no-tracking notice in the claim panel (`bannerText` built from the brand name).
- `parts/C.html`: the amber "Unverified email or phone changes" banner on the member profile.
