# A fixed country-scope stub hides a dropped request

- Lesson: Assert that resolveFromRequest was called with the request and that the service received that scope. Pin every projected field the scope lookup reads, including user_id on each $project and $unionWith. Cover every kind, including region with and without the gating market. A region is the union of its countries.
- Why: The controller uses `this.adminScope ? await this.adminScope.resolveFromRequest(req ?? {}) : HQ_ACCESS`, and the scope service is optional. A stub that returns a fixed scope passes when the request is dropped. In production that resolves to head office, so every country admin sees every market. Dropping user_id folds every market into the home market through the null-market rule. Every non-HQ test used kind country, so a mutant keyed on scope.kind survived. The pattern that caught it, from #4671, is a real AdminScopeService with stand-ins and req.user.scope.
- Source: #4671
