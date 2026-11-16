import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import {
  readKeyFromInput,
  type KeyInput,
} from './posthog-deletion-drain.key-input';

/*
 * #6645 step 4b: the key is read from standard input only. Piped input is read
 * to its end. A terminal gets a prompt with no echo (raw mode), and the terminal
 * is restored whatever happens.
 */

const KEY = 'phx_LEAKTEST_0123456789';

function sink() {
  const written: string[] = [];
  return { write: (text: string) => written.push(text), written };
}

/** A terminal stand-in: raw mode on and off is recorded. */
function fakeTerminal() {
  const emitter = new EventEmitter() as EventEmitter &
    KeyInput & {
      rawModes: boolean[];
      paused: boolean;
    };
  emitter.isTTY = true;
  emitter.rawModes = [];
  emitter.paused = true;
  emitter.setRawMode = (mode: boolean) => {
    emitter.rawModes.push(mode);
    return emitter;
  };
  (emitter as unknown as { resume: () => void }).resume = () => {
    emitter.paused = false;
  };
  (emitter as unknown as { pause: () => void }).pause = () => {
    emitter.paused = true;
  };
  (emitter as unknown as { setEncoding: () => void }).setEncoding = () =>
    undefined;
  return emitter;
}

describe('#6645 > readKeyFromInput: piped input', () => {
  it('reads to the end and keeps what it was given, line break included', async () => {
    const input = new PassThrough();
    const output = sink();
    const pending = readKeyFromInput(input as KeyInput, output);
    input.write(`${KEY.slice(0, 5)}`);
    input.end(`${KEY.slice(5)}\n`);
    await expect(pending).resolves.toBe(`${KEY}\n`);
    expect(output.written.join('')).not.toContain('LEAKTEST');
  });

  it('answers an empty string for an empty pipe', async () => {
    const input = new PassThrough();
    const pending = readKeyFromInput(input as KeyInput, sink());
    input.end();
    await expect(pending).resolves.toBe('');
  });

  it('refuses input that is far too long for a key, with a fixed message', async () => {
    const input = new PassThrough();
    const pending = readKeyFromInput(input as KeyInput, sink());
    input.end('x'.repeat(100_000));
    await expect(pending).rejects.toThrow('The key input is too long.');
  });

  it('turns a stream error into a fixed message that holds none of its text', async () => {
    const input = new PassThrough();
    const pending = readKeyFromInput(input as KeyInput, sink());
    input.destroy(new Error(`reading ${KEY} failed`));
    const error = await pending.catch((e: Error) => e);
    expect((error as Error).message).toBe('The key could not be read.');
  });
});

describe('#6645 > readKeyFromInput: a terminal', () => {
  it('prompts, reads with raw mode on, never writes the typed characters, and restores the terminal', async () => {
    const tty = fakeTerminal();
    const output = sink();
    const pending = readKeyFromInput(tty, output);
    tty.emit('data', KEY.slice(0, 10));
    tty.emit('data', `${KEY.slice(10)}\r`);
    await expect(pending).resolves.toBe(KEY);
    expect(tty.rawModes).toEqual([true, false]);
    expect(tty.paused).toBe(true);
    const printed = output.written.join('');
    expect(printed).toMatch(/key/i);
    expect(printed).not.toContain('LEAKTEST');
    expect(printed).not.toContain('phx_');
  });

  it('lets backspace remove the last typed character', async () => {
    const tty = fakeTerminal();
    const pending = readKeyFromInput(tty, sink());
    tty.emit('data', 'abcX\u007f\u0008\n');
    await expect(pending).resolves.toBe('ab');
  });

  it('given Ctrl-C > then it rejects with a fixed message and restores the terminal', async () => {
    const tty = fakeTerminal();
    const pending = readKeyFromInput(tty, sink());
    tty.emit('data', 'abc\u0003');
    await expect(pending).rejects.toThrow('The key prompt was cancelled.');
    expect(tty.rawModes).toEqual([true, false]);
    expect(tty.paused).toBe(true);
  });

  it('given Ctrl-D > then it ends the input like a line break', async () => {
    const tty = fakeTerminal();
    const pending = readKeyFromInput(tty, sink());
    tty.emit('data', `${KEY}\u0004`);
    await expect(pending).resolves.toBe(KEY);
  });

  it('given a terminal error > then it restores the terminal and rejects with a fixed message', async () => {
    const tty = fakeTerminal();
    const pending = readKeyFromInput(tty, sink());
    tty.emit('data', 'abc');
    tty.emit('error', new Error(`tty ${KEY}`));
    const error = await pending.catch((e: Error) => e);
    expect((error as Error).message).toBe('The key could not be read.');
    expect(tty.rawModes).toEqual([true, false]);
  });

  it('given a terminal that cannot switch off echo > then it refuses instead of reading in the clear', async () => {
    const tty = fakeTerminal();
    delete tty.setRawMode;
    await expect(readKeyFromInput(tty, sink())).rejects.toThrow(
      'This terminal cannot hide what is typed.',
    );
  });
});
