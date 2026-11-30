# Use a legacy row without a provider id to prove an insert loses

- Lesson: For the unguarded conversion lifecycle path, insert a legacy row with the same numeric conversion id and no provider id just after the real first read. Keep the legacy unique numeric index active.
- Why: A complete rival row can match the late upsert filter, so MongoDB updates it and never exercises duplicate recovery. The incomplete legacy row misses that filter but still occupies the unique numeric key. The server refuses the insert, and the recording pins both the winner read and the conditional retry.
- Source: #6403 Part 9b, PR A, step 30 on the MongoDB 8.3.7 replica set.
