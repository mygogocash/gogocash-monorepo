# Disable file mentions when the prompt is untrusted

- Lesson: In the Agent SDK CLI 0.3.325, @path mentions in a string prompt are read with the Read tool, and folders are listed, before the model runs and without asking canUseTool. Only the CLI read block applies. When a prompt carries untrusted text, set CLAUDE_CODE_DISABLE_FILE_MENTIONS=1 in the SDK env and pin it.
- Why: Pull request text goes into the prompt. An @path mention reads files without the path guard. Do not use the broader attachments switch.
- Source: #6969
