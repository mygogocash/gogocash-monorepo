# Pin store error identity when its name is persisted

- Lesson: Give the shared port contract a known store error and assert that each failing operation rejects with that same instance.
- Why: The RevenueCat webhook records a settlement error's name as its failure code. An assertion that checks only for rejection lets a wrapper silently change the stored code.
- Source: #7281 (`notes/reviews/7281-a242830-firstpass2.md`, M3)
