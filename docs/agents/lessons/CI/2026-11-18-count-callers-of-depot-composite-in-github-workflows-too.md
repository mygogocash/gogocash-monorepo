# Count callers of a .depot composite in .github/workflows too

- Lesson: Count callers of a .depot composite in .github/workflows too.
- Why: .github/workflows/native-ios-macos.yml uses ./.depot/actions/setup-node-monorepo, and #6775's blast radius missed it.
- Source: #6775 ([6775-68ad42a])
