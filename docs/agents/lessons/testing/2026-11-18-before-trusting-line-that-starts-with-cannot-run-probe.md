# Before trusting "a line that starts with // cannot run"

- Lesson: Before trusting "a line that starts with // cannot run", probe the skip with a template-literal line holding ${...}, a backslash-continued string, and a block comment closed by //*/.
- Why: #6760 r2: all three ran a sink under node 26 while CHAIN-EVAL passed the file; the round-0 review had called the skip evasion-free.
- Source: #6760 ([6760-962a69c-r2])
