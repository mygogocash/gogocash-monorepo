# A held conversion keeps the partner's status word in raw.original_conversion_status, not in partner_status

- Lesson: To count or list held (`quarantined`) conversions by the partner's status, read `raw.original_conversion_status` (trimmed, lower-cased). Do not read `partner_status` for them.
- Why: `recordPartnerStatus` writes `partner_status` only while `conversion_status` is not `quarantined`, so a row held on first sight never gets one. A census keyed on `partner_status` reads every held row as having no status, and its "approved or paid" money line comes out as zero, which looks like an answer and is not.
- Source: #4157 (legacy quarantine census; `recordPartnerStatus` in `conversion-ingest.service.ts`; the admin Held list already maps its partner status from `raw.original_conversion_status`)
