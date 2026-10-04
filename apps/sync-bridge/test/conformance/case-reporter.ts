// The conformance tiers' results reporter (#3018; plan §14.2-B). The
// workflow runs each tier with this reporter next to spec:
//
//   NODE_OPTIONS="--test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=./test/conformance/case-reporter.ts \
//     --test-reporter-destination=$RUNNER_TEMP/conformance-<tier>.jsonl"
//
// One JSON line per top-level test: the test file that ran it, relative to
// apps/sync-bridge, its name and its outcome, the (file, name) id ./cases.ts
// registers. Nothing else leaves: no error, no skip reason, no output, no
// duration. Subtests and suites are left out, since the registry names
// top-level tests only. ./summary.ts reads the files back.
//
// An event's `file` is where test() was called, which for the shared
// harnesses and suites is test/rs0/harness.ts or test/support/*. The file
// that ran it is the event's `entryFile` where node:test reports one, and
// otherwise the file whose run began last: each test file is a top-level
// test of its own, dequeued before its tests, and the tiers run one file at
// a time (--test-concurrency=1). A file's own pass is left out; its own
// failure (it did not load) is kept, under the file's path.

import { relative, resolve, sep } from "node:path";
import type { TestEvent } from "node:test/reporters";

import { PACKAGE_ROOT } from "./list-tests.ts";

export type Outcome = "pass" | "fail" | "skip" | "todo";

export interface ResultRecord {
  readonly file: string;
  readonly name: string;
  readonly outcome: Outcome;
}

type Completed = Extract<TestEvent, { type: "test:pass" | "test:fail" }>;

interface Located {
  readonly name: string;
  readonly nesting: number;
  readonly file?: string;
  readonly entryFile?: string;
}

/** A test file's own top-level test: named by its path, located at that file. */
const isFileTest = (data: Located) => data.nesting === 0 && data.file !== undefined && resolve(data.name) === data.file;

/** A todo test's failure does not fail the run, so todo wins over fail. */
function outcomeOf(event: Completed): Outcome {
  if (event.data.todo !== undefined && event.data.todo !== false) return "todo";
  if (event.type === "test:fail") return "fail";
  if (event.data.skip !== undefined && event.data.skip !== false) return "skip";
  return "pass";
}

function relativeOf(file: string | undefined): string {
  if (file === undefined) return "";
  return relative(PACKAGE_ROOT, file).split(sep).join("/");
}

export default async function* caseReporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  let running: string | undefined;
  for await (const event of source) {
    if (event.type === "test:dequeue" && isFileTest(event.data)) {
      running = event.data.file;
      continue;
    }
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const data: Located = event.data;
    if (data.nesting !== 0 || event.data.details.type === "suite") continue;
    if (isFileTest(data) && event.type === "test:pass") continue;
    const file = isFileTest(data) ? data.file : (data.entryFile ?? running ?? data.file);
    const record: ResultRecord = { file: relativeOf(file), name: data.name, outcome: outcomeOf(event) };
    yield `${JSON.stringify(record)}\n`;
  }
}
