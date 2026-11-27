# Give every write that names a lease holder a case where another owner holds the key

- Lesson: For each lease write whose filter names the holder (renew, checkpoint, failure release), add a contract case where another owner holds the key and assert that every stored lease is unchanged, compared in a typed canonical form. A held-key case for the renew does not cover the other writes: each sends its own filter.
- Why: On #6929 only the renew had such a case, so an adapter that dropped `owner_token` from the checkpoint and the failure release (M20) passed both contract legs. A scanner whose lease expired mid-page would then move the new holder's expiry and cursor, and a third tick could take the lease while the second scanner still ran.
- Source: #6929 (fix round 1, H2)
