---
type: Directive
title: Page headlines
description: The back bar carries the Profile menu's section label and the page's own name sits beneath it — the rule, its two shapes, and the gate that holds them.
tags: [audience:internal, content, customer]
timestamp: 2026-09-16T00:00:00Z
---

# Page headlines

**The back bar names the SECTION, and the Profile menu is where section names
come from.** The page's own name is the heading directly beneath it.

The Profile menu is where a member meets these pages, so its label is the name
they learn — and it is the name the bar carries. A page that heads itself
differently has renamed itself between the tap and the screen.

## The base

`profileHubMenuItems` in `apps/app/src/design/webDesignParity.ts`. Take the
row's `label` verbatim.

## The two shapes

**A page that IS a menu row** — Referral, Missing Orders, Wallet — carries the
same words in both places. Missing Orders set it: one constant rendered in the
back bar and as the heading above the intro, so the two cannot drift.

**A page that lives UNDER a section** — consent preferences under the legal
group, the missing-invite claim under Invite your Friends — carries the
**section** in the bar and its **own name** as the heading beneath it. Take the
section string from the parent page's own title constant, never a second copy
of the words.

## The gate

`apps/app/src/__tests__/profile-menu-headline-parity.test.ts` fails the build on
any mismatch. Adding a page means adding it there; an exception means declaring
it there.

## What it caught

Three pages had drifted when the rule was written down (2026-09-16):

| Route | Menu said | Page said |
| --- | --- | --- |
| `/referral` | Invite your Friends | Referral |
| `/quest/history` | GoGoQuest History | Quest History |
| `/age-verification` | Age Verification | Age verification |

## Where the shape came from

`/privacy-center` has carried the legal **section** in its bar since an owner
call on 2026-08-15, with "Consent preferences" — its own Profile menu label —
as the first thing under it. That was not an exception to this rule; it is this
rule, written before it was named.
