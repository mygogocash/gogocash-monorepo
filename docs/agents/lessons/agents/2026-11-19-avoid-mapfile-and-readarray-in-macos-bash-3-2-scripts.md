# Avoid mapfile and readarray in /bin/bash scripts on macOS 3.2

- Lesson: Build bash arrays from spec list files using `while IFS= read -r l; do A+=("$l"); done < file` (or `specs=( $(cat file) )` when paths have no spaces), never `mapfile` or `readarray`.
- Why: macOS `/bin/bash` is version 3.2 and lacks `mapfile` and `readarray`, causing background `test:mongo` scripts to exit 127 immediately.
- Source: #6796 (6796-3b0e751), #6797 (6797-b286e1d)
