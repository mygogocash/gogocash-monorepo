# Read long files with the Read tool in ~300-line chunks instead of capped Bash output

- Lesson: Because the RTK hook caps Bash output at 200 lines (printing `[rtk] output capped at 200 results` last), a long `sed | grep` of a digest looks complete when truncated; read long files with the Read tool in chunks of about 300 lines.
- Why: On #6821, the first Bash read of the GoGoPass digest stopped at step 40.
- Source: #6821 (6821-a621f2e)
