# A cache scan keeps only token values

- Lesson: When a secret scan reads a token cache, add only the values of access_token, refresh_token, and id_token. A verdict that names the label oauth_token must still be posted.
- Why: Collecting every string also collects the cache type label. The review is then redacted after the spend and billed at the cap.
- Source: #6969
