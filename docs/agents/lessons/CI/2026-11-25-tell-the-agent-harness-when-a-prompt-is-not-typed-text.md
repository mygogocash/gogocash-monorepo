# Tell the agent harness when a prompt is not typed text

- Lesson: A harness that reads the prompt for mentions or commands is part of the trust boundary. When the prompt is built from text a user did not type, say so to the harness (`verbatimPrompts: true` in the Claude Agent SDK), and prove the frame by reading the request the real pinned CLI sends, not the options object.
- Why: The reviewer framed every word of a pull request in marked blocks, and 202 tests on the options passed. The pinned CLI still read the user message for `@` mentions and copied each one into a system-role message after it, outside every block: one line of a description was enough. Only a run of the real CLI against a local stand-in for the API showed it.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding H1
