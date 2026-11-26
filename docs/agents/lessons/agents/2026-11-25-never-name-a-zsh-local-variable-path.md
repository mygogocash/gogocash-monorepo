# Never declare a zsh local variable named path

- Lesson: Never name a zsh `local` variable `path`; pick a distinct variable name such as `target`.
- Why: In zsh, `path` is tied to `PATH`, so setting a local `path` clobbers `PATH` and makes the next `node` or `cat` in that function exit 127.
- Source: #6990 (`notes/reviews/6990-fa6d12a-firstpass.md`)
