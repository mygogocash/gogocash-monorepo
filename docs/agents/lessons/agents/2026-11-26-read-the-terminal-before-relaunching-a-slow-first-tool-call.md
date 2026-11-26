# Read the terminal before relaunching a slow first tool call

- Lesson: When `orca-launch` reports a confirm mismatch with `tool_use=0`, read the session terminal before relaunching. A max-effort session can think for more than 40 seconds before its first tool call, past the 20 by 2 second confirm loop, while the profile and model already match. If it is working, arm the waiter yourself.
- Why: #7019's delta re-check was reported as a mismatch at about 1 minute 47 seconds, with no waiter armed, while the session was still thinking.
- Source: #7019 (`notes/lessons-inbox.md`)
