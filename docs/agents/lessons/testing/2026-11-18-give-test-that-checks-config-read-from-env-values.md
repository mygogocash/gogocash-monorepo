# Give a test that checks config read from the env values that are not the defaults

- Lesson: Give a test that checks config read from the env values that are not the defaults.
- Why: #6690's timeouts test used 15000 and 10000, the defaults, so a config that ignored the env still passed.
- Source: #6690 ([6690-fd6bbfc])
