# Member recorded routes need a real ObjectId subject

- Lesson: A recorded spec for a member offer route must send a 24-hex `user.sub`, and reset `Types.ObjectId.index` plus the written collection before every step that inserts.
- Why: `findMyOffer` and the favorite routes construct `new Types.ObjectId(user_id)`. Part 1's `recorder-member` subject is not an ObjectId, so those routes answer a cast error instead of the case the step names. A pinned generator reuses one `_id` until the counter and the previous row are cleared, and the HTTP body keeps that `_id`.
- Source: #6463
