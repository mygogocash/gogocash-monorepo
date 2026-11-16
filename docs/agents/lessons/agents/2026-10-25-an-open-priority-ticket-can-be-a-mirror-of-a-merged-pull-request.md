# An open priority ticket can be a mirror of a merged pull request

- Lesson: A sweep of 72 open p1 issues found about 45 were short Linear mirrors, opened 12 to 18 seconds after the implementing pull request merged, and house style writes `Part of` and never `Closes`, so grepping the ticket number finds nothing.
- Why: 32 were shipped and live, 17 more were shipped but waited on a device check or a flag that defaults off, and only 7 needed new code. Some fixed pull requests exist only on the pre-reset archive branch, and a title match can call a re-landed pull request lost.
- Source: #6655 (this PR), coordinator's notes, 25 Oct
