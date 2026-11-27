# A stubbed matched count cannot pin a compare-and-swap filter

- Lesson: A step that stubs `updateOne` to return `matchedCount: 0` pins the code after the write, not the filter that makes the write a compare-and-swap: drop the guard field from the filter and the stub still answers 0. Make the miss real instead. Wrap `updateOne` so that it first moves the stored row in the same session, then calls the real method: the real filter matches nothing, and a filter without the guard field matches and commits.
- Why: On #6905 step 60 stubbed the result, so dropping `source_payload_hash` from the state update's filter changed no answer. Step 98 moves the stored hash inside the transaction. The original refuses with "Quest score state CAS was lost.", and the mutant commits the apply.
- Source: #6905
