import { captureEveryLog } from 'src/test-support/capture-every-log';
import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * What the code under record logged during one step: every Nest level and
 * `console`, in order (#6463 Part 14). It is the effect source
 * `offer-coupon-reads.recorded.mongo.spec.ts` keeps as a local function (Part
 * 13), written once here for the recorded specs that follow it.
 *
 * Two things are scrubbed so a recording is the same on every run and machine:
 * - a store error names the harness's database, which carries the process id
 *   and the start time (`recorded_<name>_<pid>_<time>`);
 * - the exception filter logs the stack as a second text argument, whose frames
 *   hold this machine's paths and the service's line numbers, so only the
 *   header line is kept, and its arrow character becomes `->` (the recordings
 *   keep ASCII).
 */
export function everyLogEffect(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  const scrub = (text: string) =>
    text.replace(/recorded_\w+?_\d+_\d+/g, 'recorded_<database>');
  const plain = (value: unknown): unknown => {
    if (value instanceof Error) {
      return { error: value.name, message: scrub(value.message) };
    }
    if (typeof value === 'string') {
      return scrub(value.split('\n    at ')[0]).replace(/\u2192/g, '->');
    }
    return JSON.parse(scrub(JSON.stringify(value ?? null)));
  };
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const calls = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map(plain),
      }));
      capture?.restore();
      capture = undefined;
      return calls;
    },
  };
}
