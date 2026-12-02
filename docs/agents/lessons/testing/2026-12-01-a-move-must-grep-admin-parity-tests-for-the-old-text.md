# A move must grep the admin parity tests for the source text it changes

- Lesson: When a change rewrites a line of API source (for example a model call moved behind a port), grep `apps/admin` for that exact text before landing. Admin contract-parity tests read API files as text and pin lines such as `await this.withdrawMethodModel.deleteMany({`.
- Why: #7330 changed `user.service.ts` to `await this.userErasurePort.deleteWithdrawMethods(`, and `adminV2MembersQuest.contract-parity.test.ts:881` still expected the old line. The affected-project filter skipped the admin suite on #7330 and on main, so main stayed green while every PR that runs the admin suite would fail.
- Source: #7330 and this fix.
