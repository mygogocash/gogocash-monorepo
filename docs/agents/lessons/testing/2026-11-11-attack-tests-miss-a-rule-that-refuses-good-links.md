# Attack tests miss a rule that refuses good links

- Lesson: Put the old rule, the head rule, and the new rule side by side and fuzz so that old-refuses implies new-refuses.
- Why: On 11 Nov 2026 attack-only tests (160 passed) still refused legitimate Lazada URLs, nine brand:b0%2520x facets and 17 10:NN times, that the pre-change rule accepted.
- Source: #5143
