# Insert tie-break decoy rows in the order that makes the natural order wrong

- Lesson: To prove a `_id` tie-break on rows that share an instant, insert the two rows so that the store's natural order picks the wrong one (the lower id first when the code takes the higher id). Inserted in the order the code already wants, the sort without its tie-break returns the same row and the mutant survives.
- Why: The score history's row before the range and the customer rating's latest audit row both survived with their `_id` tie-break removed, because the seeded rows went in as 32 then 31 and 41 then 40, which is already the answer of the id order. Re-seeding them as 31 then 32 and 40 then 41 killed both.
- Source: #6402 Part 20
