# Prove a masker's key check with a live wrong-key plant in a scratch step

- Lesson: Prove a recording masker's key verification with a live plant: a scratch step writing a row whose key is one hex digit off must fail at the masker, while the right-key twin recorded into a scratch folder replays green.
- Why: Planting a wrong key directly inside a saved recording fails only the `toStrictEqual` comparison and does not prove the masker itself rejects wrong keys.
- Source: #6968 (`notes/reviews/6968-de01f5f.md`)
