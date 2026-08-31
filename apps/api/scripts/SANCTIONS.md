# Sanctions / restricted-party denylist (#2190)

Fill [`sanctions-denylist.json`](./sanctions-denylist.json) with:

```json
{ "entries": [{ "iso2": "XX", "reason": "operator-visible hold reason" }] }
```

[`seed-market-availability.ts`](./seed-market-availability.ts) seeds those
markets at `launched: false` + `hold_reason`. The seed refuses to run while this
list is empty, and refuses if any entry is missing a valid ISO-2 or reason —
dropping a hold would open account placement in that market. Empty until
counsel/ops author the list — do not invent sanctions codes.
