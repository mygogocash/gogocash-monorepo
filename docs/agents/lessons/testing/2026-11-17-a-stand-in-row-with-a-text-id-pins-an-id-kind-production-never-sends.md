# A stand-in row with a text `_id` pins an id kind that production never sends

- Lesson: When a port crosses ids as text and the adapter turns them back into ObjectIds, an old unit assertion that a filter carries the stand-in's text ids fails on the move, because the stand-in's rows had text `_id`s and the real rows have ObjectIds. Do not make the adapter send text to keep that literal. Change only the literal to the ObjectId of the same hex, say so in the PR body, and leave the proof to the real-MongoDB command recording taken before the move.
- Why: Two assertions in `withdraw-sla-reminder.service.spec.ts` pinned `$in: ['6a9c...']`. The adapter sends `new ObjectId('6a9c...')`, which is what the service sent in production, where it passed the `_id` values it had read. Keeping the text would have meant a production command that matches nothing.
- Source: #6401 Part 9 (`apps/api/src/ops-alert/withdraw-sla-reminder.service.spec.ts`)
