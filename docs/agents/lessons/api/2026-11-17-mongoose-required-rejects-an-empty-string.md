# Mongoose required rejects an empty string

- Lesson: A `@Prop({ required: true })` string rejects `''` in `model.create` with a ValidationError before the partial unique index is consulted. Prove "keyless rows never collide" by inserting those rows with the raw collection, and prove a claim of `''` throws and is not the named `'duplicate'`. Do not treat an empty string as a successful claim.
- Why: The #6401 plan said an empty string passes mongoose required because it is a string. `OpsAlertDelivery.idempotency_key` is required, so `claim({ idempotency_key: '' })` never reaches the partial index `{ $gt: '' }`. A contract that expected `'claimed'` failed on the ValidationError, and naming that error `'duplicate'` would hide a refused write.
- Source: #6401
