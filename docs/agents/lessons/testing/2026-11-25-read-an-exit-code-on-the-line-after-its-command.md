# Read an exit code on the line after its command

- Lesson: In an evidence script, put `code=$?` on the line after the command. Inside `echo "$(other) exit=$?"` the value is the status of `other`.
- Why: The results file of the reviewer said `exit=0` on every line, and each was the status of `node --version`. The pass counts beside them were real, which is why nobody saw it.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding L9
