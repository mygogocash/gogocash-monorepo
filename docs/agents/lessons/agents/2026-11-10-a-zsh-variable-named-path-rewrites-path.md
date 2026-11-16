# A zsh variable named path rewrites PATH

- Lesson: Do not assign path, cdpath, fpath, manpath, or module_path in zsh. Those names are tied to the matching uppercase variable.
- Why: On 10 Nov 2026 assigning path= rewrote PATH for that command, so cmp, basename, sed, ls, and rg were reported command not found. The same tie hit during the 9 Nov promote loop.
- Source: #5710
