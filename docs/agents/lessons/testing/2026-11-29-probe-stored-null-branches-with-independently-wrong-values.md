# Probe stored-null branches with independently wrong values

- Lesson: For a marker with a stored-null kind, test non-null JSON values under the null kind and a different kind alongside a valid stored-null value.
- Why: The #7219 mutants that relaxed JSON-null equality and widened the kind list survived the per-conjunct tests of fix round 2.
- Source: #7219
