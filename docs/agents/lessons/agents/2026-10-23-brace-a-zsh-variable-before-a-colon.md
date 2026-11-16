# Brace a zsh variable before a colon

- Lesson: Brace a zsh variable before a colon: "${SHA}:refs/heads/<branch>". Zsh history modifiers apply inside double quotes, so "$SHA:refs/heads/x" becomes <sha>efs/heads/x. Build the refspec once, echo it into the log, and read that line before waiting on the gate. A wrapper whose last command is echo or tail exits 0, so the task notification says completed and the push never happened. Brace "${m}" as well: "$m['\"]" starts an array subscript and dies with "bad math expression".
- Why: The push form was learned on 23 Oct 2026. "$b:apps/..." ate the :a modifier and every branch looked like a missing file. It repeated on #5192 (2 Nov), four pushes on 3 Nov, #2867 (13 Nov), and #5494 (14 Nov).
- Source: #5192
