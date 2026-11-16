# Quote a zsh word that starts with equals

- Lesson: Quote a zsh word that starts with =. An unquoted echo === looks up the command == and aborts the whole semicolon chain, so later commands never run and missing output looks like an empty result. A bash script run by path is not affected.
- Why: That lookup killed echo === and echo == on 1 Nov 2026. The same form aborted a command chain again on 16 Nov (#6557).
- Source: #6557
