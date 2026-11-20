# Pin randomUUID on the node:crypto module object, not on a namespace import

- Lesson: To make a recorded step that draws `randomUUID()` repeat byte for byte, spy on the module object itself: `jest.spyOn(jest.requireActual<typeof import('node:crypto')>('node:crypto'), 'randomUUID')`, with a counter the step restarts. A spy on `import * as crypto from 'node:crypto'` changes swc's interop copy, and production code compiled as `(0, _nodecrypto.randomUUID)()` keeps reading the real function, so the request keys and attempt tokens stay random and the recording never replays.
- Why: In #6402 Part 36 the enforced image save of `PATCH /admin/update-offer/:id` stored a real UUID in its 503 message (`Retry with key offer-media:<id>:<uuid>`) and in the programme's `logo_asset` until the spy moved to the module object; after that, a re-record and three replays were identical.
- Source: #6402 (Part 36)
