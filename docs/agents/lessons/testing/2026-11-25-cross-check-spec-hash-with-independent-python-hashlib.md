# Cross-check recorded spec hashes with an independent Python hashlib script

- Lesson: Check a spec's independent hash against a third implementation (such as Python `hashlib` over `json.dumps(sort_keys=True, separators=(',', ':'))`) without trusting either JavaScript path.
- Why: A non-JS implementation confirms the exact expected hashes (such as `#6970` r2 step 05 and step 33 for `null` vs `0`) independently of both production and test helpers.
- Source: #6970 (`notes/reviews/6970-21810bb.md`)
