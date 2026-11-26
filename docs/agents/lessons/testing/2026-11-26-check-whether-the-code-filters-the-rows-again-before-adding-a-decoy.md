# Check whether the code filters the rows again before adding a decoy

- Lesson: Before adding a decoy for a query predicate, check whether the caller filters the rows again in memory. `restsOnInviterWord` asks for approved claims, and `attributionRestsOnInviterWord` keeps only approved claims again, so dropping `status: 'approved'` from the query can change no answer, whatever the seed. Record the step anyway, state the equivalence, and prove it with a mutant that drops both layers.
- Why: On #6901 the first pass asked for a paying step with a pending inviter-word claim. That step (43b) leaves the one-layer mutant at commands only; the mutant that drops the query predicate and the in-memory filter changes its answer.
- Source: #6901
