# Test apparently dead `$unset` branches under concurrent saves on real MongoDB

- Lesson: Before removing an `$unset` guard that looks like a no-op, reproduce concurrent unversioned saves on real MongoDB to verify whether a race still reaches it.
- Why: In #6373, removing `else if (!unset.includes(field)) unset.push(field)` allowed two racing unversioned saves to leave a referral bonus period with an end date and no start date.
- Source: #6373 (#5256)
