# Spy all six Nest logger levels, static Logger, and console with util.inspect

- Lesson: In privacy and log-leak specs, spy all six Nest levels (`log`, `error`, `warn`, `debug`, `verbose`, `fatal`) on `Logger.prototype` AND on static `Logger`, spy `console`, and inspect arguments with `util.inspect` at depth instead of `JSON.stringify` (which prints an `Error` as `{}`). Nest 12.4.0 defines all six on `Logger.prototype`, so `debug` and `verbose` are caught once spied rather than bypassing the prototype spy, whereas static `Logger` and `console` do not go through it.
- Why: On `#6665`, spying only five levels with `JSON.stringify` let `fatal` logs, a logged `Error` carrying note words, static `Logger.log`, and `console.log` survive, while spying all six prototype levels killed the service and adapter `debug`/`verbose` mutants that `#6597` had missed.
- Source: #6665, #6597
