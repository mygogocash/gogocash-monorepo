# Probe ObjectId equality in projection assertions

- Lesson: Check that the installed Jest matcher distinguishes different ObjectId values and distinguishes ObjectIds from hex text before relying on it to pin a lean projection.
- Why: For #7125, `toStrictEqual` distinguished both and matched Mongoose and driver ObjectIds that represented the same value.
- Source: #7125
