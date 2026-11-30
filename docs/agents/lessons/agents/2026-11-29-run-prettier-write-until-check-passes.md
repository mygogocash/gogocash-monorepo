# Run prettier --write until --check passes: one pass can leave a call chain the next pass joins

- Lesson: After formatting new files with `npx prettier --write` (from `apps/api`), run `npx prettier --check` on the same files before `lint:ci`, and write again until the check passes: prettier 3.9.10 is not idempotent on a hand-broken call chain whose last argument is an object.
- Why: In #6404 Part 5 one `--write` turned a hand-written `h.port().findMembershipsDue({ ...QUERY, tierId })` chain into `h` / `.port()` / `.findMembershipsDue({` on three lines; `lint:ci`'s `prettier --check` refused that file, and a second `--write` joined the chain again.
- Source: #6404 Part 5 (PR B)
