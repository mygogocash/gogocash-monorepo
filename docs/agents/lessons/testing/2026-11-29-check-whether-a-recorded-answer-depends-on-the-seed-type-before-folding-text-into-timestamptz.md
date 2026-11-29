# Check whether a recorded answer depends on the seed's stored type before folding text into timestamptz

- Lesson: For each typed column, check whether a recorded step's answer depends on the seed's BSON type (a hydrated read cast to Date, then an equality filter on the raw field) before folding text into `timestamptz`.
- Why: #7227 turns the recording `support-webhook/77`'s "never claimed" into a claim once its text `last_auto_ack_at` becomes a real time.
- Source: #7227 (`notes/reviews/7227-9bac932.md`)
