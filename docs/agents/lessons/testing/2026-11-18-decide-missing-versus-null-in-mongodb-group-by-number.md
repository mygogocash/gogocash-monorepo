# Decide missing-versus-null in a MongoDB $group by the number of _id fields, not the stage

- Lesson: Decide missing-versus-null in a MongoDB $group by the number of _id fields, not the stage: a field path or a one-field object key merges missing into null, a key of two or more fields keeps them apart in every stage (probed on 8.3.7).
- Why: The #6777 lesson and its fake's header attribute it to first versus later stage.
- Source: #6777 ([6777-6ef6a1f])
