# A port row's hex-string id matches nothing on a Mixed id path

- Lesson: When a service starts handing its callers a port's plain row, give `_id` back as an ObjectId at the service boundary (`storedObjectId(row._id)`), or check every caller first. `@Prop({ type: Types.ObjectId })` is a Mixed path under @nestjs/mongoose, so a hex string there is not cast: a filter on it matches nothing and a write stores text. Run the e2e files the change touches through `npm run test:mongo`; plain `npm run test:e2e` skips a real-Mongo file and reports green.
- Why: #6925 returned registration's user row with a hex-string `_id`. The inviter's quest award lookup on `Point.referral_id` found no row (2 of 21 tests of `quest-task-progress.e2e-spec.ts` on rs0, while plain `test:e2e` skipped all 21), and a MiniPay sign-up would have stored `user_identities.user_id` as text. The recorded replay still passed, because the recorder writes both forms as the same hex.
- Source: #6925
