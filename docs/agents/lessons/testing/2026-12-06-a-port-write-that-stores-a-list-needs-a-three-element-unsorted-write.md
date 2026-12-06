# A port write that stores a list needs one contract write of three or more elements out of sorted order

- Lesson: When a port method stores a list the caller passes, make at least one shared contract write send three or more elements in an order that is not sorted, and assert the stored list exactly, element for element and in the order sent.
- Why: On #8031 every contract and unit write to `keyOnce` sent zero or one key. An adapter that stored only the first key (M13) passed both contract legs and PR CI, and one that stored the keys sorted (M14) passed everything, including PR A's replay, whose one two-key row was already in sorted order. A write of `['OPT-34C-B002', 'ZZ-34C-B002', 'AA-34C-B002']` killed both on both legs.
- Source: #8031
