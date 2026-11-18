# Keep scratch files out of any copy you run knip in

- Lesson: Keep scratch files out of any copy you run knip in: scripts/lint-model-injection.main.mjs, which I had added to the copy, was knip's only "Unused file" and turned a clean gate into exit 1.
- Why: A clean PR looked red until the scratch file was removed.
- Source: #6764 ([6764-705dd34])
