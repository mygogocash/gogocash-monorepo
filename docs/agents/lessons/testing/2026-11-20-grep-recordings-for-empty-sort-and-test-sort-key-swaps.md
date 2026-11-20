# Grep recordings for "sort":{} and run sort-key swaps before trusting re-records

- Lesson: Before treating a byte-identical re-record as proof of sorts, grep recordings for `"sort":{}` and `"key":{}` (serializers without a `Map` case print `{}`); when `"sort":{}` appears, run a sort-key swap mutant (such as `_id` for business time), not only direction flips or dropped sorts.
- Why: On #6819, 269 sorted finds read `"sort":{}`; on #6824, 209 sorts read `{}` and direction flips and drops died on row order while sorting by `_id` passed 143 steps.
- Source: #6819 (6819-fb53cef), #6824 (6824-7d585fa)
