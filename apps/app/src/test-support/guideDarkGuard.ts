import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * Design-mix dark mode (owner, 2026-10-18). A converted folder reads its
 * colours from useGuide() / useGuideStyles(), or GUIDE_ON_BAND for what sits
 * on the green band, never from GUIDE (the day palette) directly. Each area's
 * guard test passes its folders here.
 */
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/** Every `file:line` under these folders (or files) that reads a colour from GUIDE directly. */
export function guideDayPaletteReads(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const full = join(appRoot, path);
    const files = statSync(full).isDirectory() ? tsxFiles(full) : [full];
    return files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ index, line }))
        .filter(({ line }) => /\bGUIDE\./.test(line) && !/^\s*(import|\/\/|\*|\/\*)/.test(line))
        .map(({ index }) => `${relative(appRoot, file)}:${index + 1}`),
    );
  });
}
