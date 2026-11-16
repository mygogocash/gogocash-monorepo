# A shared payout href opens the withdrawals hub

- Lesson: Open a payout row on the owner's member Withdrawals, `/withdraw/<owner id>?section=withdrawals`. The shared payoutHref `/withdraw/<payout id>` lands on the hub, which reads user ids.
- Why: The API answers "User not found" for a payout id on that hub. Find linked records still uses payoutHref, because UniversalSearchPayout carries no user id, so a fix there needs the search payload to return one.
- Source: #6118
