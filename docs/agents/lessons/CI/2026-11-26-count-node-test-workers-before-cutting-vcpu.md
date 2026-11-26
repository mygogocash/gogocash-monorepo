# Count node --test workers before cutting vCPU

- Lesson: Before moving a job to fewer vCPU, list its multi-file `node --test` runs. `node --test` runs `os.availableParallelism() - 1` files at once, so a CPU-sample replay cannot see the worker count. A trial run can.
- Why: #7029 moved `delivery scripts · guards` to 2 vCPU and it went from 448.8 s to 538.6 s, about 90 s toward a 600 s timeout, so it stayed on 4 vCPU. On 4 vCPU the runner uses three workers; on 2 vCPU it uses one.
- Source: #7029 (`notes/lessons-inbox.md`, `notes/reviews/7029-4f42b82.md`)
