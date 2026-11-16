# macOS curl has no Brotli, so search the shared chunk

- Lesson: On macOS system curl 8.7.1, request `Accept-Encoding: gzip` with `--compressed`. A `br` response is never written to disk. The entry bundle does not hold feature code: the static export splits into about 340 chunks, and a feature string lives in one `__shared` chunk the entry references.
- Why: On 9 Nov a check of #5954 looked empty because curl could not store the Brotli body. The string `system alert accept (app)` was in one `__shared` chunk, not the entry.
- Source: #5954
