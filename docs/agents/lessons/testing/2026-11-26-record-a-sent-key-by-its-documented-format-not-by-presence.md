# Record a sent key by its documented format, not only by its presence

- Lesson: When a provider stand-in records only whether a request carried a key (a retry key header), a swap of that key for a look-alike value (the claim key for the retry key) replays byte for byte. Record whether the key has its documented format instead (LINE's retry key is a UUID in hexadecimal notation). Every key that was right keeps the same boolean, so no recording moves, and a swapped key records false on every step that sends one.
- Why: In #6894 the LINE stand-in recorded `typeof key === 'string'`, so `retryKey: claim.row.provider_message_id` at `support-inbox.service.ts:1136` (R12) passed all 69 steps. With the format check it fails the provider record of each of the 8 LINE steps that push with a key, and race 69; a full re-record from an empty folder still diffs 0 lines.
- Source: #6894
