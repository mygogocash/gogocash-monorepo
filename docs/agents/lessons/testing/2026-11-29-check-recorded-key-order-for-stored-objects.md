# Check recorded key order for stored objects

- Lesson: When a reader returns a stored object, check response bytes and ETags from recordings before adopting jsonb. Document any key-order departure the adapter cannot preserve.
- Why: The banner recording families in #7225 preserve different key orders. #7261 identified that jsonb would reorder a forwarded flash-sale appearance object.
- Source: #7225, #7261
