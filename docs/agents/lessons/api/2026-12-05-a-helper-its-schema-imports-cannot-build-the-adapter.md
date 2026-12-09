# A helper whose schema imports it cannot build the adapter as a fallback

- Lesson: Before a moved helper falls back to `new Mongo*Adapter(...)`, check whether the schema the adapter injects imports a value from that helper (for example `REFERRAL_VISIT_STEPS` in `schemas/referral-visit.schema.ts`). If it does, the helper takes the port as a required dependency and imports only its type; the service and the specs pass the port.
- Why: The value import closes a cycle helper -> adapter -> schema -> helper. Under CommonJS one side then reads an export before it is set, and the schema can register an enum of `undefined` or the class can be undefined at decoration time, which fails at start-up or in a spec far from the edit.
- Source: #6467 Part 6, PR B.
