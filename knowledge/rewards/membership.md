---
type: Policy
title: Membership tiers
description: The GoGoPass badge renders only for paid tiers.
tags: [audience:internal, rewards]
timestamp: 2026-07-26T00:00:00Z
---

# Membership tiers

The **GoGoPass badge** renders only for subscribers whose `membership_tier` is
`gogopass` or `gogopass-pro`.

Any other value — including empty or absent — gets no badge. Do not infer
membership from the presence of a wallet, a subscription record, or a billing
row; read `membership_tier`.

`membership_tier` is one of the fields `syncProfileSessionFields` merges into
the session after profile load, alongside username, wallet, and `avatar_url` —
so it may be absent on first paint. See
[wallet-state](../ledger/wallet-state.md).
