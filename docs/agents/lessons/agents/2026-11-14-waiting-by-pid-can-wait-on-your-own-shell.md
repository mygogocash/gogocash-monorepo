# Waiting by pid can wait on your own shell

- Lesson: Waiting by pid can wait on your own shell when the command that finds the pid also echoes the label.
- Why: `caffeinate -w` sat the full 590 seconds although the push had landed 92 seconds after launch. Wait on the launcher log marker, or confirm the pid's command before waiting.
- Source: #6655 (this PR), coordinator's notes, 14 Nov
