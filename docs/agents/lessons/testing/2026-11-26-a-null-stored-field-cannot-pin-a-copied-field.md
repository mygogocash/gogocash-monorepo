# A null stored field cannot pin a copied field

- Lesson: When a move replaces "pass the stored row" with a copy of named fields, mutate each copied field on its own, and check that the stored row holds a non-null value in it.
- Why: A row that stores null cannot tell a dropped field from a null one when the consumer maps a missing value to null (`?? null`). Step 33 stored null in `amount_minor`, `tx_hash`, `log_index` and `chain_id`, so dropping each copy still passed.
- Source: #6903 S2 to S5, step 33
