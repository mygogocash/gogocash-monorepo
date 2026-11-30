# Bind SQL NULL for a nullable JSON object or array

- Lesson: When a nullable jsonb column checks for an object or array, bind SQL NULL for the nullable value and keep any separate presence marker consistent.
- Why: The #7214 asset CHECKs refuse JSON null. The brand-grouping recordings include stored null assets the reader must represent.
- Source: #7214
