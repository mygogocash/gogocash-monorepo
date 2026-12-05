# Test a module export's effect, not a spy on it

- Lesson: In `apps/api`, `jest.spyOn(module, 'exportedFunction')` on a TypeScript module's named export fails with "Cannot redefine property", because the compiled module defines its exports as non-configurable getters. Do not change the module to make the spy work. Set up the real inputs and assert the effect the export has on them, such as the row it writes or the flag it raises.
- Why: The #6465 Part 10 switch scenario first tried to spy on `flagManualMemberRateAfterPartnerSync` to prove that the sync handed it Fee Structure's fee. The spy threw before the test ran. The scenario now stores a fee row and a Manual programme whose rate is above the partner's new rate, and asserts the one `offer.member_rate.above_partner` flag and its `metadata.fee_percent`. A mutant that drops the fee read is caught by this assertion.
- Source: #6465 Part 10
