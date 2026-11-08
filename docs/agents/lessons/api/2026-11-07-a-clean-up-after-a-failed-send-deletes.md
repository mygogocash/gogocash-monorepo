# A clean up after a failed send deletes only the row this request wrote

- Lesson: When a request upserts a code or token by contact and then gives it up because its email failed, match the delete on what this request wrote (its `otpHash`, which bcrypt salts per request, or its id), never on the contact key alone; pin it with a double-submit race through `otpRowStore()` and `heldSends()` from `src/test-support/otp-row-store.ts`.
- Why: The second request of a double submit replaces the code and emails it; when the first request's send then fails, a delete by `{ userId, channel, target }` removes the newer code the member is holding.
- Source: #5722 (#5765 review L3)
