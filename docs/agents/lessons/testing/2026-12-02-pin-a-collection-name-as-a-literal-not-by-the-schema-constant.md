# Pin a collection name as a literal, not by the schema's constant

- Lesson: In the MongoDB leg of a contract, compare the created collection's name to the literal existing name (`'reauth_proofs'`), not to the constant the schema's `collection` option uses.
- Why: In #7385 the spec compared the collection to `REAUTH_PROOF_COLLECTION`, which is also the schema's setting. Pointing the constant at another name moved both sides together and left all 19 proof contract cases green.
- Source: #7385
