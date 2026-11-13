# Do not read `is_new_user: true` as "this account was just created"

- Lesson: To decide that an account is new, test its age (the creation time every ObjectId carries), not only `is_new_user`. The Firebase and LINE sign-in branches return `is_new_user: true` and `auth_flow: 'register'` even when `registerVerified` handed back an existing account (`created: false`, from a race or a legacy `line_<id>` row).
- Why: A first-time email keyed on `is_new_user` alone would reach an old member whose legacy row re-registers, and no spec that builds a brand-new user would show it.
- Source: #5726 (slice 5.6, welcome email)
