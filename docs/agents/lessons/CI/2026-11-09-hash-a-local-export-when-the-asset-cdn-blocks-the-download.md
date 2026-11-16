# Hash a local export when the asset CDN blocks the download

- Lesson: The EAS asset CDN blocked an iOS asset download with Cloudflare 1010 even when the manifest auth header was sent.
- Why: Hash a local export and compare it with the served manifest. The launch-asset hash matched, so the block was the CDN, not a missing asset.
- Source: #5122
