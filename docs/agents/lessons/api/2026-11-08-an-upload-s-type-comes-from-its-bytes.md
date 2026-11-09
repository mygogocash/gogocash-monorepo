# An upload route's type allowlist reads the bytes with publicObjectHttpMetadata

- Lesson: To limit an admin upload to some picture types, run `publicObjectHttpMetadata(buffer)` (`src/media/public-media-type.ts`) on the bytes from `readMulterUploadBuffer`, refuse any detected type outside the list with a 400, and hand the store the detected type and a name with the matching extension. Do not trust `file.mimetype` or the name, and do not hand-roll another magic-byte table.
- Why: `POST /admin/catalog/media/uploads` stored any file up to 5 MB; R2 typed it from the bytes, but an SVG or an HTML page named `.png` was still stored. A JPEG named `.png` also kept the wrong extension in its key.
- Source: #5862 (P-L1)
