# A reused port read can drop the old call's projection

- Lesson: In a move pull request, before you send a call through a port method that already exists, compare that method's query with the call it replaces: the filter, the `.select()` and `.lean()`. A boolean or existence answer hides the difference. When they differ, add a method that sends the old command exactly, and pin it with a wire case that compares the whole logged command (`expect(after).toEqual(before)`), not only `shapeOf`.
- Why: In #6464 Part 12 the bulk import's shop slug check sent `findOne({ shop_slug, _id: { $ne } }).select('_id').lean()`. `BrandReadPort.isShopSlugTaken` answers the same boolean, but it sends no `.select('_id')`, so the move would have read whole brand rows where the import read only ids. The shard diff and the unit specs could not show this; a wire pin on the full command could.
- Source: #6464 Part 12, PR B
