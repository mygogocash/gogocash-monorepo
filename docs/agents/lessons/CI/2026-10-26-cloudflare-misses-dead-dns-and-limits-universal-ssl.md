# Cloudflare misses dead DNS, and Universal SSL covers one label

- Lesson: After deleting DNS, query the authoritative nameservers. Do not treat an empty Security Overview as proof the name is gone. On the Free plan, do not proxy a name with two labels under the zone: Universal SSL covers one subdomain level only.
- Why: On 26 Oct Cloudflare only flagged unproxied hosts that answered on port 80 or 443. The dead records, which are the takeover risk, never showed up as insights. A name like x.staging could not be proxied on Free for that SSL limit.
- Source: #6655 (this PR), coordinator's notes, 26 Oct
