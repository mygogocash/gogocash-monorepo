# Pin controller @Roles and @RequirePermission with viewer and custom-role-with steps

- Lesson: A custom role passes only through `@RequirePermission`, so a route's 'custom role with the permission is let in' step pins both permission removal and change without needing a 'without' step on every route; sweep each route's `@Roles` and `@RequirePermission`.
- Why: On #6816, a 32-job gate sweep (~3 minutes) killed every `@Roles` and `@RequirePermission` mutant on its viewer or custom-role-with step even though only one route had a 'without' step.
- Source: #6816 (6816-7bc9f26)
