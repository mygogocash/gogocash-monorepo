# The e2e seed has no legal documents

- Lesson: `seed:e2e` seeds no legal documents, so home logs a 404 for `/legal-documents/terms-of-service/current` and NF-02 is red locally.
- Why: A local red on that check is the missing seed, not a product regression.
- Source: #5990
