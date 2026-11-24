# Run git log -S from a bare clone

- Lesson: For "can any writer store this shape", walk removed writers with `git log -S` and read the DTO and service at the parent commit. A shallow `blob:none` worktree cannot serve that search; use a bare clone, and do not unshallow the shared clone.
- Why: On #6846 the flag route stored the raw `reason` into `flag_reason` until 402c7de101 (27 Jun 2026), which a grep of today's tree cannot show. On #6852 and #6858 the shared clone could not run the pickaxe, and a bare clone could.
- Source: #6846, #6852, and #6858 (removed writers), 21 Nov 2026
