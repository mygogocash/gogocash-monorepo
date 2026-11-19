# Keep rm out of bash -c setup scripts and run deletions in separate commands

- Lesson: Keep `rm` out of any `bash -c` script that also performs setup (such as copying files), and run literal-path deletions in their own separate command.
- Why: The Bash tool safety check rejects the entire script if any `rm` triggers it, so the committed-recordings copy beside the `rm` in `#6793` never ran and the replay on `main` failed 71 of 71.
- Source: #6793 (6793-afb7418). See also [use-literal-paths-in-rm-rf-and-compile-into-fresh-folders](./2026-11-18-use-literal-paths-in-rm-rf-and-compile-into-fresh-folders.md).
