# Mutate catch blocks in controller helper files when auditing route recordings

- Lesson: When auditing route recordings for caught errors, grep helpers the controller calls (such as `optionalAdminActor` in `admin/activity/admin-activity.actor.ts`) for `catch`, mutate each `catch` away, and expect a 'caller with no subject' step per calling route.
- Why: On #6816, the two route folders contained no `catch` blocks, so mutating only `.catch()` inside those folders missed the real `try/catch` killed by 11 steps.
- Source: #6816 (6816-7bc9f26)
