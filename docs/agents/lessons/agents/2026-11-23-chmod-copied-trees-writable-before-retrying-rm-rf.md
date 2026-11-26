# Retry rm -rf after chmod -R u+rwx when cleaning up cp -R copies

- Lesson: Because `cp -R` preserves source directory modes, removing a copied tree can fail on read-only directories; retry `rm -rf` after `chmod -R u+rwx`, which does not follow symlinks inside the tree.
- Why: Candidate lesson listed under "Lessons learned" in #6881 for cleaning up copied directories in `scripts/orca`.
- Source: #6881 (inbox candidate), 22 Nov 2026
