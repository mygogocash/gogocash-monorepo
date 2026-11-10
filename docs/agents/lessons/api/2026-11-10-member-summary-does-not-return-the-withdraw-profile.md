# Do not return the withdraw profile as a member summary

- Lesson: Call `buildWithdrawUserSummary` only for flags and the join time, then project an allowlist. Do not return that profile, and do not copy the withdrawal detail's `/^[A-Za-z0-9]{2,8}$/` onto a new currency field. Pin currency to the known codes and fold anything else to `unknown`. The Admin MCP redactor copies those checks and does not call the contracts projector.
- Why: The withdraw profile carries email, phone, a wallet address and a street address. An 8-digit account fragment matches that currency pattern, so a digit token would leave the API as if it were a currency.
- Source: #5708
