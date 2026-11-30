# Check constructors on current main

- Lesson: When a data-access move changes a service constructor, search current `main` for hand-built instances and typecheck the merged tree before queuing the PR.
- Why: A recording spec merged after #7299 branched still passed two models to the constructor. Git merged the branches cleanly, but API typecheck failed and 21 of 34 replay cases failed.
- Source: #7299
