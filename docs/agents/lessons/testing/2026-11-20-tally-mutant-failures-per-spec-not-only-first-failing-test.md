# Tally mutant failures per spec rather than logging only the first failing test

- Lesson: When a mutant sweep reports the first failing test, also tally failures per spec file so spec ordering does not hide which contract test actually pins a rule.
- Why: On #6815, four guard-gained mutants on call 33 printed the release spec first, and only the per-spec tally showed the contract's named unguarded-write tests also caught them.
- Source: #6815 (6815-6f34642-firstpass)
