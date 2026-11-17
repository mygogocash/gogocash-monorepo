# Prove recordings match pre-move code by replaying or re-recording against main

- Lesson: To prove committed recordings match `main`'s pre-move behavior (even after a squashed move), replay them with `RECORD_RESPONSES` unset against a scratch copy of `main`'s service (`git show <base>:<file>`), or wire the old service into scratch spec copies, move the committed recording folders aside (`RECORD_RESPONSES=1` writes only missing files), re-record, and `diff -r`.
- Why: A PR commit alone cannot prove recordings predate a move; replaying passed 3/3 on `#6664` and re-recording produced 31 of 31 byte-identical files on `#6665`.
- Source: #6664, #6665
