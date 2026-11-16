# Ask a Plan agent for short result chunks

- Lesson: Ask a read-only Plan agent up front for SendMessage chunks of at most 6 items, and use a general-purpose agent when the result must be a file. Stop the agent once the output is verified.
- Why: On 25 Oct 2026 three Plan agents each returned 22 to 26 tickets, and the idle notification cut each result after about 4 KB. They cannot write a file, including under a temp directory, so a second round of chunks and a late stop cost about 20 minutes.
- Source: #6655 (this PR), coordinator's notes, 25 Oct
