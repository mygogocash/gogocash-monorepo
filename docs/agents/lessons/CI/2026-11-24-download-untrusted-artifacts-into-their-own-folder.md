# Download untrusted artifacts into their own folder away from always() posts

- Lesson: Download artifacts produced by a job that ran PR code into a separate folder, and post from a separate job that reads only the trusted job's artifact rather than an `always()` step reading the job's own output directory.
- Why: An `always()` step reading from an artifact downloaded into the job's own output folder can post data planted by the earlier PR-code job.
- Source: #6969 (stage-1 M1, coordinator inbox)
