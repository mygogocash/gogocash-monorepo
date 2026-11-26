# Run risk-tier.test.mjs and a mutant locally before passing a risk-tier PR

- Lesson: Run `node --test scripts/risk-tier.test.mjs` and a mutant on the head yourself before passing a risk-tier PR, rather than relying on a green CI gate.
- Why: `scripts/risk-tier.test.mjs` runs in no CI job and no pre-push gate, so a green CI check run gives no evidence for a risk-tier pin.
- Source: #6990 (`notes/reviews/6990-fa6d12a.md`)
