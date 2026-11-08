# A per-address mark stores the address's fingerprint and is compared at send time

- Lesson: When a mark belongs to an address rather than a member (a bounce, a complaint), store a sha256 of the trimmed, lower-cased address beside it and apply the mark only while the member's current address has that fingerprint; write it with a compare-and-set on the address just read, and keep a clear time so a late event about an earlier email cannot mark it again.
- Why: A member-level flag would keep suppressing after the member changes address by any of the many paths that write `email` (own change, admin save, sign-in fill), and hooking every writer to clear it is the kind of rule one new path forgets.
- Source: #5724 (slice 3.2, suppression)
