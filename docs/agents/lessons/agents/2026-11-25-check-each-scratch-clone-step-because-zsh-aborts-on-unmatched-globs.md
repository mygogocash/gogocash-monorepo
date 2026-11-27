# Check every scratch-clone step because zsh stops && chains on unmatched globs

- Lesson: Check every scratch-clone step's output before relying on the clone, and avoid unguarded optional globs (such as `tsconfig*.json`) inside zsh `&&` chains.
- Why: In zsh, `cp -c -R a b && ... tsconfig*.json ...` stops at the first unmatched glob (`no matches found`) and silently skips all remaining copy steps in the `&&` chain.
- Source: #6902 (`notes/reviews/6902-52447b1.md`)
