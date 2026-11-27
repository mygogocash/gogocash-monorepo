# Check the coordinator event key from a spelled preimage

- Lesson: When the coordinator recorded suite masks an `event_key`, hash the preimage spelled in the spec: `quest_id`, `conversion_id`, `source_payload_hash`, `epoch`, `delta`, and `replay_generation` only when it is above 0. Do not call `questScoreTransitionEventKey`.
- Why: The coordinator masker checked `job_key` and replaced every 64-hex `event_key` with a stand-in. A change to the ledger key would stay green.
- Source: #6970
