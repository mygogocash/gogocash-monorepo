# Do not pass -- after the mode in BSD chmod

- Lesson: On macOS BSD `chmod`, option parsing stops at the mode argument, so `chmod -h u+rwx -- path` treats `--` as a filename, changes the mode on `path`, and still exits 1.
- Why: Candidate lesson listed under "Lessons learned" in #6881 for BSD `chmod` invocations in `scripts/orca`.
- Source: #6881 (inbox candidate), 22 Nov 2026
