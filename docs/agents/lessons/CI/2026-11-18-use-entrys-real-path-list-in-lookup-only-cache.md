# Use the entry's real path list in a lookup-only cache probe

- Lesson: Use the entry's real path list in a lookup-only cache probe.
- Why: Actions/cache versions entries by path, so probe 51j7nwwn37 looked up a key main was hitting with a dummy path and got "Cache not found".
- Source: #6775 ([6775-68ad42a])
