# Route a PR away from the Opus review on path words too, not only on risk-tier paths

- Lesson: When deciding whether a PR may skip the Opus review, check money, privacy and sign-in words in every changed path (cashback, billing, erasure, wallet and so on, whole words for short ones such as point or token) on top of `scripts/risk-tier.mjs` and the `.coderabbit.yaml` Opus path rules, and fail toward Opus.
- Why: Over the last 80 merged PRs the path rules alone sent 58 to the bots, including Neon money-table migrations and erasure adapters that live outside the protected folders; with the words added, 26 went to the bots and none of them touched money or member data.
- Source: review-route.mjs dry run, 1 Dec 2026 (founder decision "CR review: A")
