# A young unmatched webhook answers 503 so the provider retries

- Lesson: When a signed webhook arrives before the row it refers to exists (a Resend bounce or complaint with no matching send yet), answer 503 while the event is younger than the retry window (here 10 minutes) so the provider retries; after that window, accept and ignore.
- Why: A 200 on an unmatched early event is never sent again, and the bounce or complaint mark is lost.
- Source: #5886 (W-3)
