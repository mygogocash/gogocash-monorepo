# Write a gitleaks default-rule control as an assignment, or a property inside an object

- Lesson: For a gitleaks default-rule control, write `buyer_token = "<40 random hex>"` or `buyerToken: '<hex>'` inside an object; `const buyer_token = '<hex>';` gives no finding.
- Why: The first control in the #7231 review was silent and would have proved nothing about the clean scan.
- Source: #7231 (`notes/reviews/7231-2fde9db.md`)
