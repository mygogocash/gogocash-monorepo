# Match the skipped count to the Mongo specs

- Lesson: In a first pass with no MongoDB, run the unit gate with `env -u QA_LOCAL_MONGO_URI` and check that the skipped test count equals the sum of the Mongo specs' own test counts.
- Why: On #6851 that sum was 291 (129+65+83+7+7). A bare "5 skipped" names no suite and does not show that none ran.
- Source: #6851 (skipped Mongo specs), 21 Nov 2026
