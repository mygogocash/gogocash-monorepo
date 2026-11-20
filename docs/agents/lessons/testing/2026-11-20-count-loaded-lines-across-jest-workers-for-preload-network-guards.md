# Count per-process loaded lines across jest-runner workers for preload network guards

- Lesson: When proving no network access via `NODE_OPTIONS=--require`, log one `loaded` line per process from the preload (`net.Socket.prototype.connect` and `dns.lookup` non-loopback wrapper), count the `loaded` lines across `jest-runner` workers before reading `0 blocked`, and run a refuse-connect and fetch control.
- Why: On #6817, `test:mongo` passed `NODE_OPTIONS` into 8 processes including both `jest-runner` workers across 556 tests with 0 blocked.
- Source: #6817 (6817-dd462ee)
