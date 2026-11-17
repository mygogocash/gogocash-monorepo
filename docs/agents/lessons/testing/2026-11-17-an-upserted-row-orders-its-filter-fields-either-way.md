# An upserted row orders its filter fields either way

- Lesson: When you prove re-recorded files byte-identical with `diff -r`, also compare them with sorted keys, and name any file whose raw diff is only key order. MongoDB 8.3.7 stores the equality fields an upsert copies from its filter (here `type` and `conversion_id`) in either order from run to run, with the same code and input. The replay compares with `toStrictEqual`, which ignores key order, so it passes either way.
- Why: In #6714 two re-records of main's unchanged code differed from the committed files, and from each other, only in the order of `type` and `conversion_id` in the upserted rows of `attr-reject.json` and `attr-track-pending.json`. The fixed `attr-confirm-billable.json` flipped the same way between re-records of the fix. A raw `diff -r` alone would have blamed the change.
- Source: #6714
