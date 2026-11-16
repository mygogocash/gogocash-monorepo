# A parity pin on a repeated literal stays green

- Lesson: In an admin `*.contract-parity.test.ts`, capture the function, handler, or DTO block by name, assert it matched once, and assert inside that block. Prove the pin with one API mutant that must fail the parity file.
- Why: On 30 Oct 2026, reviews of #4713 and #4721 each changed 5 to 8 API rules and every parity test stayed green. The checks used file-wide `toContain` on literals that occur 2 to 4 times, or checked a word and not the call, exception class, or order.
- Source: #4713
