# Give each counted site its own kept-variant rows and cross-site widenings

- Lesson: When one rule is counted at two sites, give each site its own kept-variant rows (missing status, different case, null) rather than only refused rows, and widen each conjunct at each site by a value the other site keeps.
- Why: In the #6862 review, ND-REJ and ND-STNULL passed fake 42/42 and MongoDB 43/43 at the no-domain count while their mintable-site twins died because every kept-variant row had a reviewed domain.
- Source: #6862 (6862-502d844.md), 23 Nov 2026
