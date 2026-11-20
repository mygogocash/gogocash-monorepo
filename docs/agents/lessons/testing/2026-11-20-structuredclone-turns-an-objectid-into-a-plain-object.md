# structuredClone turns an ObjectId into a plain object, so a fake store that copies rows with it loses every id

- Lesson: `structuredClone` keeps a `Date` but drops the class of an `ObjectId`: the copy is a plain object with the id's buffer, so `instanceof Types.ObjectId` is false, `equals` is gone and `toHexString()` throws. An in-memory fake that copies rows on the way in or out must use a copy that rebuilds an id (`new Types.ObjectId(value.toHexString())`) and a date, and walks only plain objects and arrays.
- Why: #6465 Part 6. The click write fake copied a created link with `structuredClone`; 20 of 125 contract tests then failed with a stored `user_id` that was no longer an id, and a duplicate insert was answered `created`, because two "ids" that are plain objects never match. The real-MongoDB run of the same contract was green, so the fault was the fake's alone.
- Source: #6465 (Part 6)
