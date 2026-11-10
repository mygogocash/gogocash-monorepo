# A digit token is not a withdrawal status

- Lesson: Do not accept `status`, `method`, or `rejection_code` on an admin withdrawal read with `/^[a-z0-9_]{1,40}$/`. A payout account of digits matches that pattern. Pin status to `WITHDRAW_KNOWN_STATUSES`, method to the strings the withdraw service writes (`bank_transfer`, `minipay_manual`, `on_chain`, `on_chain_signature`) plus the older labels stored rows still carry (`bank`, `crypto`, `metamask`, `coinbase`, `minipay`, `minipay_auto`) so old withdrawals do not read `unknown`, and rejection_code to `isWithdrawRejectionCode`. The Admin MCP redactor copies those checks; it does not call `adminV2WithdrawalDetail`, so a contracts-only change leaves the tool echoing the digits.
- Why: The withdrawal-detail read put that digit string on the answer the agent sees, once in the contracts projector and again in the Admin MCP redactor.
- Source: #6039
