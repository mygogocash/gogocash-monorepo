# Test path-scope lints with siblings sharing the entry's prefix

- Lesson: A path-scope lint test needs siblings whose names start with the entry's name (such as `admin/scope` alongside `admin/scope-extra` and `admin/scope.helper.ts`).
- Why: In `#6668`, both a prefix `covers` bug and a prefix-filtered folder scan survived all 131 lint tests; a naive prefix mutant died only once a sibling caused an entry to cover itself.
- Source: #6668
