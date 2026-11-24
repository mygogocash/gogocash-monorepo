# A comment-only Dockerfile pin can satisfy a substring floor test

- Lesson: When reviewing a Dockerfile pin test, add a comment-only copy of the pin as a mutant. The apk floor tests in `scripts/ci-workflows.test.mjs` match anywhere in the runtime slice, so a comment `# apk add ... "pkg>=x"` satisfies them.
- Why: On #6855, 10 of 10 required mutants died and the comment-only probe survived, as it does on the libxslt precedent.
- Source: #6855 (comment-only pin), 21 Nov 2026
