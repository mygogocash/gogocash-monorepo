# A service built with Object.create has none of the members it gained later

- Lesson: A spec that builds a service with `Object.create(Service.prototype)` skips the constructor, so injected members and field initializers (`logger`, `analytics`, `connection`) are all undefined. Set each one the code path reads (`svc.analytics = { capture: async () => undefined }`), and when the spec fails with `Cannot read properties of undefined`, read what that line touches before you edit the fixture.
- Why: Once its quest fixture was right, the #5418 spec still failed with `Cannot read properties of undefined` on `analytics`, and on `connection` when that was left out. `WithdrawService.logger` is read only by a worker that finds the prize already paid, a path that depends on how the eight concurrent workers interleave.
- Source: #5418
