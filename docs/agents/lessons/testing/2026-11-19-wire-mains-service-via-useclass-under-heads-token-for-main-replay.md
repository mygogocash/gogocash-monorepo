# Bind main service via useClass under the head class token when replaying without tracked edits

- Lesson: When replaying a recorded spec against `main` service in-place via untracked `zz-scratch-*` files (cleaned in a trap), keep the head service class as the Nest DI token and provide `main` service class with `useClass`.
- Why: A plain import swap fails to boot because real controllers (such as `PointController` in `#6800`) inject the head service class token.
- Source: #6800 (6800-61d7358-firstpass)
