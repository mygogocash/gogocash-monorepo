# Seed a stored value that differs from the code's fallback

- Lesson: When a test proves that code reads a stored setting, seed a value that is not the default the code uses when the setting is missing, and keep the default case as a second test. A test that seeds the same number as the fallback passes whether the code reads the store or ignores it.
- Why: The #6465 Part 10 switch scenario seeded Fee Structure's fee as 30, which is also what the Manual fee flag assumes when no fee row exists. CodeRabbit (CR1, PR #7680) showed that a service that stopped reading the fee and always used 30 still passed. The scenario now has a second case with a stored fee of 20, where the same 3% Manual rate against a 4% partner rate must not be flagged (ceiling 3.2% instead of 2.8%). The mutant `manualFeePercent = 30` fails that case on the in-memory fake and on real MongoDB, on both the legacy and the enforced path.
- Source: #6465 Part 10, PR #7680 fix round 1
