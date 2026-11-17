# Mutate a covered guard both alone and with the guard in front of it

- Lesson: When an earlier guard already covers a later guard's case in existing tests, mutate the inner guard both alone and together with the earlier guard.
- Why: In `#6603` round 3, mutating the lease check before `step: frozen` survived the whole file alone because renewals between collections kept the lease alive.
- Source: #6603 round 3
