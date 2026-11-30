# Record refusals for journal checks after the read

- Lesson: For cleanup that resumes from an exact journal, record a refusal with one stored identity field changed at a time and every other field matching the intent.
- Why: Removing the digest comparison in #7301 left every MongoDB command unchanged. A digest-only decoy with the correct bucket made the refusal distinguish the two implementations.
- Source: #7301
