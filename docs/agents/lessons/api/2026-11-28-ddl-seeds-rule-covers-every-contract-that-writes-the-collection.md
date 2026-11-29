# A DDL slice applies the seeds rule to every contract that writes the collection

- Lesson: Before a NOT NULL or a closed CHECK, grep the collection name and its model across `*.contract.ts`, `testing/` fakes and ports that reach it through another model's `db.collection(...)`. A reader that seeds a row without a field makes that column nullable, even when Mongoose says required and two other contracts always store it.
- Why: #7219 kept `user_id NOT NULL` because the mint-ledger and PDPA contracts store it. The alert-sweeps contract, the admin-bell contract and the mint-reservation port contract seed rows without it, and #6416 Part 2b runs the sweeps contract on this table.
- Source: #7219
