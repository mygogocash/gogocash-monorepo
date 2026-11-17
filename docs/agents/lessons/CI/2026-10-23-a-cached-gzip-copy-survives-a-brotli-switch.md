# A cached gzip copy survives a switch to Brotli

- Lesson: After a Brotli change, list every script in index.html and check content-encoding together with cf-cache-status, using a browser Accept-Encoding (gzip, deflate, br, zstd). One curl of one file is not enough, and do not purge on that evidence.
- Why: On 23 Oct the new entry and common scripts came back Brotli on a cache miss, while the Metro runtime script stayed gzip on a hit for every browser-like Accept-Encoding. It is Brotli only when Accept-Encoding is br alone. The hash had not changed, so Cloudflare kept the gzip copy (`max-age=31536000, immutable`) from before the change.
- Source: #3932
