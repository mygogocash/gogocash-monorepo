# Prove no byte changed with a git tree or blob id, not a sha256 of git diff output

- Lesson: Prove an unchanged file or folder using a git tree or blob id (`git rev-parse <head>:<path>`), never a sha256 of `git diff` output, because diff formatting varies across flags, git config, and output filters such as `rtk`.
- Why: In #6874 round 1, `git diff` and `rtk git diff` produced different hashes for an unchanged recordings folder whose git tree id was identical (`2f93ee3f3de4`) at both heads.
- Source: #6874 (6874-cd60ff4.md), 23 Nov 2026
