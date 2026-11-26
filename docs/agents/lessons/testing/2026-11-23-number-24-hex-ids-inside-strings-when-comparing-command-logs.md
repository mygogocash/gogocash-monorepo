# Normalize 24-hex ids inside strings as well as $oid before comparing command logs

- Lesson: Before comparing command logs across two runs, number 24-hex ids by first appearance inside strings (such as `shopee-<hex>` slugs, history `entity_id`, and metadata `brand_id`) as well as inside `$oid` objects.
- Why: In #6945, two runs of identical `main` code differed in 144 places until embedded 24-hex ids inside strings were normalized too.
- Source: #6945 (6945-88a7039.md), 23 Nov 2026
