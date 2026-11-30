# Retain version keys read as stored

- Lesson: Where a reader returns whole stored rows, compare fixtures that explicitly seed `__v` with fixtures that omit it before dropping the version key.
- Why: The category and membership contracts assert `__v`: 0, while related recordings expect the key to be absent on other rows.
- Source: #7223, #7228
