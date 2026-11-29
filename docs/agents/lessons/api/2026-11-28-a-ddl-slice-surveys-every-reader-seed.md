# A DDL slice surveys every reader's raw seeds

- Lesson: A DDL-only slice's seeds survey must read every reader's contract and recorded spec, including rows their harnesses store raw, not only the owning port's contract.
- Why: #7228 checked only MembershipPort and missed a nameless tier (customer-entitlement), a null user_id (admin-membership step 545) and stored-null answers (AdminGoGoPassPort). Those rows are what the later PostgreSQL readers have to insert.
- Source: #7228
