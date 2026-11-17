# A preview console line can be the edge, not the app

- Lesson: Before treating a preview E2E console failure as an app defect, search the repo for the string. Read the job log's did-not-run line, not only the failed count.
- Why: On 9 to 10 Nov 2026, #5990's NF-02 lines were Cloudflare edge injections (the inline detections script and the webmcp bridge), and neither string exists in the repo. The advisory job had also stopped at `--max-failures=10`, so an uncapped run showed 18 failed, 8 passed, and 18 skipped against 5 passed and 10 failed in the capped summary.
- Source: #5990
