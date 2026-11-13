# A field named like an id can carry the personal data you are stripping: read how the code describes it before you keep it

- Lesson: Before a minimisation, an export or a retention record marks an identifier as kept, search the repository for how other code describes its content (its name in comments and specs). Write what it holds in the disposition table, and give the dry run a count of the rows where it carries the personal value, so the decision has a number.
- Why: In #2229 `buyerId` was classified as "the legacy account id" and kept. The repository's own comments (#5341) say it is `tmn.` plus the member's phone, so the phone the decision strips survived on every row and the retention record told counsel the opposite. 144 tests had pinned the mistake because every fixture used `BUYER-n`; an independent review found it.
- Source: #2229
