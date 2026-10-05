/**
 * The archive-meta/v1 input of `init` (#3020; runbook section 5): a file
 * path, or `-` for stdin, so the founder can pipe the line archive-meta prints
 * into `init` inside the service container without writing a file there.
 * Either way the exact bytes read are hashed, and bin/sync-bridge.ts prints
 * the sha256 once `init` has recorded the bounds, for the ledger: it equals
 * what sha256sum prints for a saved copy of the same bytes. The content is
 * never printed.
 *
 * A failure is an Error whose name says what went wrong and which carries no
 * `code`, so main() prints the name alone ("cannot read the archive-meta file
 * (StdinIsATerminal)"); a failed file read keeps its errno code (ENOENT).
 */
import { createHash } from "node:crypto";

/** archive-meta/v1 is one line of counts, sizes and names: far below this even with thousands of namespaces. */
const MAX_BYTES = 16 * 1024 * 1024;

export interface ArchiveMetaDigest {
  /** Lowercase hex sha256 of the exact bytes read. */
  readonly sha256: string;
  readonly bytes: number;
  readonly source: "stdin" | "file";
}

/** process.stdin as far as this reads it. */
export interface StdinLike extends AsyncIterable<Uint8Array | string> {
  readonly isTTY?: boolean;
}

export interface ArchiveMetaInputDeps {
  /** Called only for `-`, so no other command touches stdin. */
  stdin(): StdinLike;
  readFile(path: string): Promise<Uint8Array>;
  readonly maxBytes?: number;
}

function inputError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export function archiveMetaInput(deps: ArchiveMetaInputDeps): {
  /** main()'s readFile: the text of the file, or of stdin for `-`. */
  read(path: string): Promise<string>;
  /** The digest of the last read, or null before one. */
  digest(): ArchiveMetaDigest | null;
} {
  const maxBytes = deps.maxBytes ?? MAX_BYTES;
  let last: ArchiveMetaDigest | null = null;
  const tooLarge = () => inputError("ArchiveMetaTooLarge", `the archive-meta input is over ${maxBytes} bytes`);

  const readStdin = async (): Promise<Uint8Array> => {
    const stdin = deps.stdin();
    // An operator who forgot the pipe would wait on the terminal for ever.
    if (stdin.isTTY === true) {
      throw inputError("StdinIsATerminal", "--archive-meta - reads the archive-meta/v1 line from stdin, which is a terminal; pipe it in");
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of stdin) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += bytes.length;
      if (total > maxBytes) throw tooLarge();
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  };

  return {
    async read(path) {
      const source = path === "-" ? "stdin" : "file";
      const bytes = source === "stdin" ? await readStdin() : await deps.readFile(path);
      if (bytes.length > maxBytes) throw tooLarge();
      last = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, source };
      // Decoded as readFile(path, "utf8") decodes a file.
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
    },
    digest: () => last,
  };
}

/** The line bin/sync-bridge.ts prints after a successful `init`: the digest and the byte count, never the content. */
export function archiveMetaDigestLine(digest: ArchiveMetaDigest): string {
  const from = digest.source === "stdin" ? "stdin" : "the file";
  return `archive-meta sha256 ${digest.sha256} (${digest.bytes} bytes from ${from}; record it in the ledger)`;
}
