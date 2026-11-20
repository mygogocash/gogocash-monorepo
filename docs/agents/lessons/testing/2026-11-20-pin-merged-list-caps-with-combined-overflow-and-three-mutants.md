# Pin merged-list caps with a combined-only overflow case and three cap/order mutants

- Lesson: To pin the cap of a merged list, seed a case where the merged count exceeds the page cap while each source alone does not, then run three mutants: count on one source, cap plus 1, and merge order.
- Why: On #6824, per-source cap steps 713–715 could not catch `recordsMore` counted on order-number rows alone, whereas the three mutants each failed distinct steps (719; 713–714, 719; 501, 510, 719).
- Source: #6824 (6824-4a15fff)
