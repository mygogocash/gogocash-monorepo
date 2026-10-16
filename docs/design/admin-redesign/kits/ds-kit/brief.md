# Brief: component cards for the GoGoCash Admin Design System

SP = docs/design/admin-redesign (from the repo root)
DS = SP/design-system/project (the design system's files)
SRC = SP/canvas (the approved admin redesign drafts: the source of truth)

You write component cards for a design system extracted from the approved admin redesign (Pages 1–5). The source defines
everything: copy exact sizes, paddings, radii, font sizes, colours (as tokens) and wording from SRC. Never invent a
variant the source does not have; never use a "usual" library look.

Read first: DS/README.md, DS/status-language.md, DS/page-patterns.md, DS/tokens.json (token names), DS/tokens.css.

## Files you write per component `<Comp>` (only these two, nothing else)

### DS/components/<Comp>/README.md
- Line 1: `# <Comp>`. Then the FIRST sentence = a one-line summary (it becomes the catalogue summary).
- Sections: `## When to use` (and when not), `## What you provide` (the content/data the page passes in, as a bullet list with the
  real field names where the source has them), `## Anatomy and sizes` (exact px values, token names, type style names from
  tokens.json: `body`, `body-strong`, `label`, `caption`, `caption-strong`, `id`, `id-body`, `card-title`, …), `## States`
  (only states the source has), `## Do / Don't` (3–6 bullets, from the owner rules), and `## Source` (the SRC file and the
  markup/function it comes from, e.g. `parts/blocks_d.html` isSteps, `parts/M.html` steps()).
- Name tokens (`ink-muted`, `accent-soft`, `radius-xl`, `space-16`), never hex values. Plain, short sentences. Sentence case.

### DS/components/<Comp>/preview.html
- Line 1 EXACTLY: `<!-- @dsCard group="<Group>" height=<px> -->` (Group given below; height ≈ the rendered height, 40–1200).
- Then ONE root element (a `<div>`) holding a few states of the component, nothing else: no `<html>`, `<head>`, `<body>`,
  `<style>`, `<link>`, `<iframe>`; no `<script>` unless a tiny one is truly needed (avoid).
- Style everything INLINE with CSS variables from tokens.css: `var(--ink)`, `var(--surface)`, `var(--line)`,
  `var(--radius-xl)`, `var(--space-16)`, `var(--font-mono)`, `var(--shadow-panel)`… NO literal colours (no #hex, rgb()) so the
  dark theme works. Type: either the type classes (`class="caption-strong"`) or inline `font-size/line-height/font-weight`
  copied from the source.
- Content: realistic sample data from the drafts (members, IDs, brands, amounts, dates as `dd/mm/yyyy · hh:mm`). Members:
  Somchai Jaidee 66f1c2a9e4b07d3a1c5e8f20, Nicha Wongsa 670a8b13c2d94e5f6a7b8c90, Pim Sukjai 66ff0e7d5c4b3a2918076f5e,
  Mali Thongdee 66e9a0b1c2d3e4f5a6b7c8d9, Krit Nakorn 66d8b7a6c5d4e3f2a1b0c9d8 (wallet frozen since 11/10/2026),
  Anan Kaewmanee 66d2e9b4a07c1f83e6b5d2a9, Arun Wongsa 6689c0d4e2a7b3f19d5e0c4a. Admins: admin.ad (you), ploy.k, nok.s.
  Emails @example.com. Phones in the regular font. Amounts "1,290.00 THB".
- The only image you may use is the sample slip: `<img src="/_blob/3764bfac92012ea5feb0b28365d98fb1" alt="…">`.
- Icons: inline `<svg width viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` with the SAME path data as the source.
- Accessible: icon-only buttons get `aria-label` + `title`; inputs get a visible `<label>`; tables use role="table"/"row"/"columnheader"/"cell" as the source does.
- Lay out for ~900px wide; must not overflow (wrap with flex-wrap / minmax(0, …)).

## Verify (required)
Run `SP/kits/ds-kit/preview.sh <Comp>`. It warns on a bad line 1 or literal colours, prints the height and writes
`SP/kits/ds-kit/out/<Comp>-light.png` and `-dark.png`. OPEN BOTH PNGs with Read and fix anything wrong (overflow, unreadable dark
text, misalignment, cut text). Set the line-1 height to the printed H. Repeat until clean.

## Owner rules to respect (from README)
Sentence case; date-time on one line `dd/mm/yyyy · hh:mm`, in tables two lines (date, then time in `caption`/`ink-faint`);
mono only for IDs/account numbers/IPs/links (with a copy button), never phone numbers; member cell = full name (`body-strong`)
+ user ID (`id`, `ink-muted`) + 24px copy button (line stays 16px tall, button `margin: -4px 0`); frames in a row equal height;
status pills always carry words; a tick that records an action is one-way, and a tick that only unlocks a final button can be unticked until the button is pressed; no emoji; no notices that repeat other content.
