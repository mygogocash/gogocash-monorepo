import type { EffectSource } from 'src/test-support/recorded-response';

/** The request a recorded step sends: its method and its path. */
export type OwnRequest = { readonly method: string; readonly path: string };

/**
 * The header `SanitisedExceptionFilter` logs for every request it answers with
 * an error: `<METHOD> <url> -> <status>`, then the message. `everyLogEffect`
 * has already turned the filter's arrow into `->`.
 */
const REQUEST_LINE = /^([A-Z]+) (\S+) -> \d{3}\b/;

type LoggedCall = { via: string; args: unknown[] };

function isForeignRequestLine(call: LoggedCall, own: OwnRequest): boolean {
  const first = call.args[0];
  if (typeof first !== 'string') return false;
  const line = REQUEST_LINE.exec(first);
  if (!line) return false;
  const [, method, url] = line;
  return method !== own.method || url.split('?')[0] !== own.path;
}

/**
 * Wraps the every-log effect so a step keeps the log lines of its own request
 * and of the code that request ran, and drops the error line of any OTHER
 * request the app answered meanwhile (#7895, CR3). The app listens on a local
 * ephemeral port, so a request from another program on the machine reaches the
 * same exception filter and is logged like any other. Without this, one such
 * request during a step fails the replay, and during a record run it is saved
 * into the new recording.
 *
 * A line is dropped only when it is a request line (`<METHOD> <url> -> <status>`)
 * for a method and path other than the step's own. Everything else the step
 * logs, including its own request line and the stack it carries, is kept.
 */
export function ownRequestLogs(
  inner: EffectSource,
  own: () => OwnRequest,
): EffectSource {
  return {
    begin: () => inner.begin(),
    end: async () => {
      const request = own();
      const calls = (await inner.end()) as LoggedCall[];
      return calls.filter((call) => !isForeignRequestLine(call, request));
    },
  };
}
