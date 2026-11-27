# Mask an absent score version as null only

- Lesson: When a recorded masker checks a job key, hash an absent `source_transition_version` as `null` only. Do not accept `0` as the same preimage.
- Why: Production keys that field with `transitionVersion ?? null` and stores it only when the integer is above 0. A masker that treated null or 0 as either value stayed green when the key function switched `?? null` to `?? 0`.
- Source: #6968
