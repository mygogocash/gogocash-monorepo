# Avoid slashes and colons in mutant job ids and check leaks after non-zero exits

- Lesson: Never put `/` or `:` in a mutant-session job id (the mutant-session runner uses the id as a log file name); after any non-zero session exit, check `ps -axo pid,etime,command | grep mongod`, `mount | grep gogocash-mongo-test`, and `cmp` edited production files against head before rerunning.
- Why: On #6816, route paths with `/` in job ids crashed session 5 on job 1, skipping cleanup and leaving a mutated controller, an orphan `mongod`, and a mounted RAM disk.
- Source: #6816 (6816-7bc9f26)
