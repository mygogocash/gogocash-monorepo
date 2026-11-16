# Never re-arm `PAID_ONLY_WITHDRAW_FROM` or set a past instant after cutover

- Lesson: Once `PAID_ONLY_WITHDRAW_FROM` passes its cutover date, never unset it and set it again, and never set a past instant.
- Why: Re-arming takes balance from orders approved in between. Setting a past instant would drop unpaid orders approved since then from balances.
- Source: #5452
