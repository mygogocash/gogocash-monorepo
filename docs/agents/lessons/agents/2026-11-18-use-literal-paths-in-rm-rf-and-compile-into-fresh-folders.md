# Use literal absolute paths in rm -rf and compile comparison trees into fresh folders

- Lesson: When cleaning up scratch clones, pass literal absolute paths (or `"${VAR:?}"`) to `rm -rf` rather than bare variable expansions like `"$R/$d"`, and build comparison trees into a fresh folder (`swc src -d dist-base`) instead of deleting the old one.
- Why: The Bash tool safety check refuses `rm -rf` on a variable path even inside `bash -c`, which rejected clone cleanups once each during `#6747` round 2, `#6773`, and `#6777`.
- Source: #6747 ([6747-906087d-r2]), #6773 ([6773-15fc560]), #6777 ([6777-6ef6a1f])
