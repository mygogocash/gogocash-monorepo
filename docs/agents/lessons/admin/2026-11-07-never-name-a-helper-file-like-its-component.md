# Never name a helper file like its component in another case (`commandPalette.ts` beside `CommandPalette.tsx`)

- Lesson: Give a component's model or helper file a name that differs by more than case (`commandPaletteModel.ts`, not `commandPalette.ts` next to `CommandPalette.tsx`).
- Why: macOS disks are case-insensitive, so Vite resolves `./CommandPalette` to `commandPalette.ts` (it tries `.ts` before `.tsx`); every render test then failed with "Element type is invalid: got undefined" locally, while Linux CI would have passed.
- Source: card #5796 (slice 1, the command palette)
