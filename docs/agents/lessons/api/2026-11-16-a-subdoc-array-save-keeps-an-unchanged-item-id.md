# A subdoc array save keeps an unchanged item id

- Lesson: When a reorder moves from `save()` to `updateOne` `$set` on a subdocument array, probe one element that is unchanged and still carries a stored `_id`, and compare `$set` element by element.
- Why: On 16 Nov 2026 (#6592, Mongoose 9.11.4) a `save()` reused the stored subdocument when the element was deep-equal, so that item kept its `_id` even though the subschema says `_id: false`. The `$set` path strips every item `_id`, and item routes that filter `items._id` then answer 200 and change nothing. A reorder where every item moved hid this.
- Source: #6592
