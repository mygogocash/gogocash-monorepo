# Swap main's unmoved service and module via Nest tokens to replay recorded and race specs

- Lesson: To prove recordings on a squashed PR match `main`, swap `git show origin/main:<path>` over the unmoved service and module in a scratch copy (or restore with `git checkout HEAD -- <paths>` in `finally` and verify `git hash-object` and clean `git status`), and run the committed recorded and race specs.
- Why: On #6822 (81 of 81) and #6827 (36 of 36), Nest-token resolution allowed the head's recorded and race specs to pass unchanged against `main`'s service and module.
- Source: #6822 (6822-a23a4d6-firstpass), #6827 (6827-1878a89-firstpass)
