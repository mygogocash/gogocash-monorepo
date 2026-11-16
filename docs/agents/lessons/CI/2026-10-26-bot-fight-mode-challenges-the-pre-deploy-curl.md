# Bot Fight Mode challenges the pre-deploy curl

- Lesson: If Pre-deploy verify fails only because Bot Fight Mode challenged the CI curl, turn that mode off and run the verify again before treating the promote as blocked.
- Why: On 26 Oct 2026 the first Pre-deploy verify of the promote failed only on that challenge from AWS. After Bot Fight Mode was turned off, the promote verified.
- Source: #4085
