# Prove recording files byte for byte

- Lesson: Move the recordings aside, re-record at the head with `RECORD_RESPONSES=1`, compare the generated files with `cmp`, and restore the originals and verify their Git blob IDs. The harness writes only missing files.
- Why: Replay checks equal parsed content. A byte comparison with fresh harness output proves the archived files have the same bytes. All six programme-rules offer-read files matched on re-record.
- Source: #7125
