# Write commit prose to a file

- Lesson: Write commit messages, PR bodies and comments to a file, then pass `git commit -F`, `gh pr create --body-file`, or `gh api` with the body read from that file. Never put prose inside a single-quoted `bash -c`. If it happens, check `git log -1` and `git status` in every worktree the text could have touched.
- Why: On 16 Nov a commit message in a heredoc inside `bash -c '...'` contained apostrophes in "the gap scan's" and "CI's". Those closed the outer quote. Bash committed only through "The gap scan", with no co-author line. The shell then ran the rest: a backtick span started a script in the wrong worktree, and the words "file and one more" ran the file utility. Nothing harmful was only luck.
- Source: #6655 (this PR), coordinator's notes, 16 Nov
