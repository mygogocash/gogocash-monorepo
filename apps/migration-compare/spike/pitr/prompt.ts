// K15 (#3017): the hidden prompt the spike reads its connection string from,
// so the string never reaches argv, the shell history or a process listing.
//
// On a terminal the input is read in raw mode, so nothing typed is echoed;
// Enter ends it, backspace edits it, Ctrl-C or Ctrl-D cancels it. From a pipe
// (a secret manager's CLI piped in) the first line is read and nothing is
// printed. The value is returned to the caller only.

import { SpikeError } from "./markers.ts";

export interface PromptInput extends NodeJS.ReadableStream {
  readonly isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
}

function fromTerminal(label: string, input: PromptInput, output: NodeJS.WritableStream): Promise<string> {
  output.write(`${label}: `);
  input.setRawMode!(true);
  input.setEncoding("utf8");
  input.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = () => {
      input.off("data", onData);
      input.setRawMode!(false);
      input.pause();
      output.write("\n");
    };
    const onData = (chunk: string | Buffer) => {
      for (const char of String(chunk)) {
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u0003" || char === "\u0004") {
          finish();
          reject(new SpikeError("prompt-cancelled"));
          return;
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else value += char;
      }
    };
    input.on("data", onData);
  });
}

function fromPipe(input: PromptInput): Promise<string> {
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let text = "";
    const done = () => {
      input.off("data", onData);
      input.off("end", done);
      input.off("error", onError);
      input.pause();
      resolve(text.split("\n", 1)[0]!.replace(/\r$/, ""));
    };
    const onData = (chunk: string | Buffer) => {
      text += String(chunk);
      if (text.includes("\n")) done();
    };
    const onError = (error: unknown) => {
      input.off("data", onData);
      input.off("end", done);
      reject(error);
    };
    input.on("data", onData);
    input.on("end", done);
    input.on("error", onError);
    input.resume();
  });
}

/** One line of `input`, read without echo; `label` is printed to `output` on a terminal only. */
export function promptHidden(label: string, input: PromptInput, output: NodeJS.WritableStream): Promise<string> {
  return input.isTTY === true && typeof input.setRawMode === "function"
    ? fromTerminal(label, input, output)
    : fromPipe(input);
}
