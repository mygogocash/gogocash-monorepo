---
type: Policy
title: Rate display
description: Customer-facing cashback labels are compact, with no "Up to " prefix.
tags: [audience:public, cashback]
timestamp: 2026-07-26T00:00:00Z
---

# Rate display

Customer-facing `cashback` labels render compact:

```
2.02%
```

**Not** `Up to 2.02%`, and not `2.02 %`.

## Rule

Normalisation happens in three places — API, admin, and mobile. All three must
agree. An agent quoting a rate to a user follows the same format.

## Related

Pending amounts in the wallet are summed and shown in the user's **local
currency** — see [wallet-state](../ledger/wallet-state.md). How those amounts
are computed (system fee + Max-cap gate) is
[conversion-net](../ledger/conversion-net.md). Shop **Max cap** labels are
disclosure (#955), not a substitute for quoting the rate format above.

## Source

`AGENTS.md` → Learned Workspace Facts.
