# Test missing-market refusal with an admin from the fallback market

- Lesson: When a country-scoped route must refuse a row with no market, use an admin whose scope includes the market the code might default to.
- Why: For referral repair history, a Vietnam admin still receives 403 if the lookup silently defaults a missing market to `TH`. A Thailand admin exposes the regression with a 200 and a history read.
- Source: #8108
