# A mint retry after a relink must not name the programme that just refused

- Lesson: In `generateInvolveDeeplinkWithTrackingRelink`, the first `/deeplink/generate` already goes out on `liveInvolveGenerateIds(storedOffer)`, which prefers the stored `provider_offer_id`. So the relink's "already relinked" answer names the programme the partner just refused. Before retrying, compare the relinked offer id with the one just called, and let the refusal stand when they match. A spec mock that answers the second call with a success hides this, because the real partner refuses the same programme again.
- Why: #6126 — every member tap on such a card made two partner calls for one refusal, which doubled partner rate use and latency. A spec test pinned the double call as expected behaviour.
- Source: #6126
