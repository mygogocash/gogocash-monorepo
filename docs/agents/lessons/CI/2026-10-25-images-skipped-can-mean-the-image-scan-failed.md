# Images skipped can mean the image scan failed

- Lesson: If promote status says the preview app is stale, or that Images was skipped, read the images workflow for that SHA. The preview app moves only when the scan repins the digest, and production builds from source.
- Why: On 25 Oct 2026 the status line was green while images.yml had failed the app-web Trivy scan on HIGH CVE-2026-111497 in brotli-libs 1.2.0-r1, which nginx:alpine ships. Eleven app commits never reached preview. The same workflow scans app-web and then the API image and exits on the first failure, so fixing app-web in #4047 exposed a second HIGH that was already waiting.
- Source: #4047
