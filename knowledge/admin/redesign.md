---
type: Surface
title: Admin redesign
description: October 2026 admin redesign handoff — page designs, the admin design guide and their build source live in docs/design/admin-redesign/ (epic #3506).
tags: [audience:internal, admin, surfaces]
timestamp: 2026-10-15T00:00:00Z
---

# Admin redesign

The founder designed a new admin look page by page on 14 and 15 October 2026.
Pages 1–5 are approved. Page 6 (Brands) is in review: the founder handed the
review to the teammate who now owns the redesign (#3513).
Tracking epic: #3506, with one ticket per page (#3508–#3513) and one for the
design guide (#3507).

**Start at [the handoff README](../../docs/design/admin-redesign/README.md).** It
links the design canvas and the design guide, lists the tickets (each names its
page's boards), and shows how to rebuild and check a page.

## Rules for building

- Build each page behind a per-page `NEXT_PUBLIC_ADMIN_DESIGN_MIX` flag, off on
  every lane, the same way the customer app's design mix rolled out. The new page
  returns early and the old code stays untouched.
- Register the design guide's tokens in the admin lint gates (design-set,
  control-system, dark-pairs) and update the design-set and control-system
  baselines page by page.
- Light mode only for new work. Sentence case, `dd/mm/yyyy · hh:mm` dates (in
  tables: the date, then the time below in small grey), mono only for IDs, account
  numbers, IPs and links (always with a copy button; phone numbers stay in the
  regular font), and the shared filter row on every list. The full list is in the
  epic and the design guide's README.
- Design files use sample data only. Never put a real order, conversion, member or
  document on the canvas.
