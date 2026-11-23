# Unwrap normalized [options, cb] args in socket-watch preloads and test with live controls

- Lesson: A socket-watch preload hooking `net.Socket.prototype.connect` must unwrap the normalized `[options, cb]` array argument, or every connect logs an empty host. Always prove the preload with a control that dials `192.0.2.1` and resolves `example.invalid` before trusting a zero count.
- Why: The first #6894 socket-watch run logged 191 false hits with empty hosts until the normalized `[options, cb]` signature was unwrapped.
- Source: #6894 (6894-51d0ba0.md), 23 Nov 2026
