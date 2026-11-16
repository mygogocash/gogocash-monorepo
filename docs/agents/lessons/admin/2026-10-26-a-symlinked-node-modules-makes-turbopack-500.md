# A symlinked node_modules makes Turbopack 500

- Lesson: A symlinked `node_modules` breaks Turbopack, the Next 16 default, and `next dev` answers every route 500 because it cannot find `next/package.json` outside the worktree root.
- Why: `npx next dev --webpack` works, and Jest and Vitest still work through the links.
- Source: #3632
