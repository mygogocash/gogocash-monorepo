/**
 * Reads the provider's personal API key from standard input, and from nowhere
 * else (#6645 step 4b). Piped input is read to its end. A terminal gets a
 * prompt with no echo (raw mode), and is restored whatever happens.
 *
 * Every error this raises is a fixed sentence. A stream error is never passed
 * on: its text could hold what was being read.
 */
export type KeyInput = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
};

/** No key is anywhere near this long; a larger input is not a key. */
const MAX_KEY_INPUT_CHARS = 4_096;

const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const BACKSPACE = ['\u007f', '\b'];

export async function readKeyFromInput(
  input: KeyInput,
  output: { write(text: string): unknown },
): Promise<string> {
  if (input.isTTY) {
    return readHidden(input, output);
  }
  return readToEnd(input);
}

function readToEnd(input: KeyInput): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let text = '';
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      finish();
    };
    input.setEncoding?.('utf8');
    input.on('data', (chunk: string | Buffer) => {
      text += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (text.length > MAX_KEY_INPUT_CHARS) {
        settle(() => reject(new Error('The key input is too long.')));
      }
    });
    input.on('end', () => settle(() => resolve(text)));
    input.on('error', () =>
      settle(() => reject(new Error('The key could not be read.'))),
    );
  });
}

function readHidden(
  input: KeyInput,
  output: { write(text: string): unknown },
): Promise<string> {
  const { setRawMode } = input;
  if (typeof setRawMode !== 'function') {
    return Promise.reject(
      new Error('This terminal cannot hide what is typed.'),
    );
  }
  return new Promise<string>((resolve, reject) => {
    let typed = '';
    let settled = false;
    const restore = () => {
      input.removeListener('data', onData);
      input.removeListener('error', onError);
      try {
        setRawMode.call(input, false);
      } finally {
        input.pause();
      }
    };
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      try {
        restore();
      } finally {
        output.write('\n');
        finish();
      }
    };
    function onError() {
      settle(() => reject(new Error('The key could not be read.')));
    }
    function onData(chunk: string | Buffer) {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const char of text) {
        if (char === CTRL_C) {
          settle(() => reject(new Error('The key prompt was cancelled.')));
          return;
        }
        if (char === '\r' || char === '\n' || char === CTRL_D) {
          settle(() => resolve(typed));
          return;
        }
        if (BACKSPACE.includes(char)) {
          typed = typed.slice(0, -1);
          continue;
        }
        typed += char;
        if (typed.length > MAX_KEY_INPUT_CHARS) {
          settle(() => reject(new Error('The key input is too long.')));
          return;
        }
      }
    }
    try {
      output.write('Personal API key (nothing is shown as you type): ');
      input.setEncoding?.('utf8');
      setRawMode.call(input, true);
      input.on('data', onData);
      input.on('error', onError);
      input.resume();
    } catch {
      settle(() => reject(new Error('The key could not be read.')));
    }
  });
}
