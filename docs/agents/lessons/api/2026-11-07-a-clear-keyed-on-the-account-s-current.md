# A clear keyed on the account's current address misses a proof that comes before the address is stored

- Lesson: When a correct code lifts a mark on an address, lift it in the write that stores the proven address too (here the email change, the email link and the admin's withdraw-page contact save), not only where the code is checked; a clear that filters on the account's current address finds nothing while the account still holds the old one.
- Why: In #5815 the verify-otp clear ran during an email change back to an address that had bounced, while the account still held the other address; the change then reinstated the old fingerprint, and every notice to the proven address, the security alert about the change among them, was skipped.
- Source: #5724 (#5815 review round 1, M1)
