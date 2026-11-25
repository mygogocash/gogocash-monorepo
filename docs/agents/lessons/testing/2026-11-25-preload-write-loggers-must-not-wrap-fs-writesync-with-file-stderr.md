# Never wrap fs.writeSync in a NODE_OPTIONS write logger with file-backed stderr

- Lesson: A write logger preloaded through `NODE_OPTIONS` must not wrap `fs.writeSync`, must keep `stderr` on a pipe, and must be verified with a no-plant control run.
- Why: A file-backed `stderr` writes through `fs.writeSync`, causing the logger to recurse inside `npm` itself and write 1.58 GB in two minutes.
- Source: #6979 (`notes/reviews/6979-e4124db-firstpass.md`)
