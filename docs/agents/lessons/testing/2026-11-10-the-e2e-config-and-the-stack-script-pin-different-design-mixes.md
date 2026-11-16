# The e2e config and the stack script pin different design mixes

- Lesson: `playwright.config.ts` pins `EXPO_PUBLIC_DESIGN_MIX` to `none`, while `scripts/e2e-stack.sh` does not, so the stack runs the new design.
- Why: A green Playwright run can be the old design while the stack script a developer starts is the new one.
- Source: #5990
