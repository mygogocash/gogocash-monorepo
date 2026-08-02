---
type: Policy
title: Admin form conventions
description: 24-hour time, real API error messages, no generic failure toasts.
tags: [audience:internal, admin]
timestamp: 2026-07-26T00:00:00Z
---

# Admin form conventions

## Time

Use **24-hour English time** in date and time pickers — flatpickr `HH:mm` and
native `type=time`. **Do not show AM/PM.**

## Errors

Surface **real API error messages** via `getApiErrorMessage()` in forms and
toasts. When the API returns a specific reason, the operator sees that reason.

A generic "Something went wrong" where the API said "commission_store must be a
number" costs a support round-trip. This is a
[no symptom patching](../practice/accuracy-and-migrations.md) rule applied to UI.
