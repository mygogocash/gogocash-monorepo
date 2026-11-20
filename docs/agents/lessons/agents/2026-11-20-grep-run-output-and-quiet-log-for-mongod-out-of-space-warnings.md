# Grep run output and quiet full log for out-of-space warnings instead of mongod.log

- Lesson: When asked to check `mongod` logs for `available disk space`, grep the run output and `quiet`'s full log instead: `test:mongo` keeps `mongod.log` inside a temporary data folder deleted on exit and prints its own out-of-space warning only on failure.
- Why: On #6828, `mongod.log` no longer existed on disk after `test:mongo` exited.
- Source: #6828 (6828-ea54168-firstpass)
