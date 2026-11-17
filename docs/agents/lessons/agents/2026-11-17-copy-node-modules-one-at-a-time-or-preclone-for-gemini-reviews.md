# Copy node_modules one directory at a time or pre-clone worktrees for Gemini reviews

- Lesson: In Antigravity (Gemini) briefs, instruct the agent to copy `node_modules` directories one at a time and confirm each copy before starting the next; if copy errors recur, give Gemini reviewers a pre-cloned worktree.
- Why: During the `#6718` re-check, an Antigravity (Gemini) review stopped with a tool error while running `cp -c -R` on `node_modules`.
- Source: #6718
