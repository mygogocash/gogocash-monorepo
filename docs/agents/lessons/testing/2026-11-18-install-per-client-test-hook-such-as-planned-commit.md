# Install a per-client test hook (such as a planned COMMIT failure) once per physical client by assignment

- Lesson: Install a per-client test hook (such as a planned COMMIT failure) once per physical client by assignment, not as a new Proxy on every pool.connect.
- Why: A per-checkout Proxy hid the adapter's own query wrapper (ROLLBACK unbounded on checkout 1) and stacked one stale layer per checkout (#6690, copied from #6621's spec).
- Source: #6690 ([6690-fd6bbfc])
