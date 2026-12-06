# An exact root override makes a transitive bump a package.json change, even when the parent's range admits the fix

- Lesson: Before you call a transitive security bump "lockfile-only", read the root `overrides` block of `package.json` for the package. A prior fix may have pinned it to an exact version (`"websocket-driver": "0.8.2"`), and then the next bump must edit that override and regenerate `package-lock.json` together, whatever range the parent declares. Write the waiver's exit, the issue and the follow-up plan that way.
- Why: On #7934 the issue said the websocket-driver 0.8.3 fix was a lockfile-only change because faye-websocket accepts `>=0.5.1`. The root override, added for the 2 Dec advisories, pins 0.8.2 exactly, so npm would keep resolving 0.8.2 until the override moves.
- Source: #7934 (the websocket-driver 0.8.2 Trivy waiver PR)
