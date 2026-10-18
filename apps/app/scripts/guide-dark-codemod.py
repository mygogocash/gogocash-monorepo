#!/usr/bin/env python3
# TEMPORARY (design-mix dark mode, S6): delete once every guide area reads useGuide().
"""Mechanical half of the design-mix dark-mode conversion (S6).

For each file given:
  * every top-level function whose body reads `GUIDE.<key>` gets
    `const g = useGuide();` as its first line, and those reads become `g.<key>`;
  * a white fill (`backgroundColor` / `borderColor` / ring / gradient stop)
    becomes `g.card`, except behind an <Image> (logos keep pure white);
  * the `useGuide` import is added.
Reads of GUIDE outside any function (module constants, StyleSheet.create)
are left alone and printed, for a hand edit (useGuideStyles or a factory).

Usage: python3 guide_dark_codemod.py <file.tsx> [...]
"""
import re
import sys

FUNC_START = re.compile(r"^(export )?(default )?function [A-Za-z0-9_]+")
CARD_CONTEXTS = [
    re.compile(r"(backgroundColor: [^,}\n]*?)GUIDE\.white"),
    re.compile(r"(borderColor: [^,}\n]*?)GUIDE\.white"),
    re.compile(r"(\d+px \$\{)GUIDE\.white"),
    re.compile(r"(\[[\d.]+, )GUIDE\.white(\])"),
]


def to_card(line: str) -> str:
    if "<Image" in line:
        return line
    for pattern in CARD_CONTEXTS:
        while pattern.search(line):
            line = pattern.sub(lambda m: m.group(1) + "GUIDE.card" + (m.group(2) if m.lastindex and m.lastindex >= 2 else ""), line, count=1)
    return line


def tidy_imports(text: str) -> str:
    """Drop GUIDE from the guideTokens import once nothing reads it."""
    body = "\n".join(line for line in text.split("\n") if not line.startswith("import "))
    if re.search(r"\bGUIDE\b", body):
        return text
    def strip(m: re.Match) -> str:
        names = [n.strip() for n in m.group(1).split(",") if n.strip() and n.strip() != "GUIDE"]
        return f"import {{ {', '.join(names)} }} from {m.group(2)};" if names else ""
    text = re.sub(r"^import \{([^}]*)\} from (\"[^\"]*guideTokens\");", strip, text, flags=re.M)
    return re.sub(r"\n\n\n+", "\n\n", text)


def convert(path: str) -> None:
    lines = open(path).read().split("\n")
    out = list(lines)
    i = 0
    converted = 0
    inserts = []
    while i < len(lines):
        if FUNC_START.match(lines[i]):
            start = i
            # One-line signature: `function X(...) {`. Otherwise the signature
            # closes on a column-0 line such as `}) {` or `}): Type {`.
            first = lines[start].rstrip()
            if re.search(r"\)(: .+)? \{$", first) and first.count("(") == first.count(")"):
                body = start
            else:
                body = start + 1
                while body < len(lines) and not re.match(r"^[})].*\)(: .+)? \{$", lines[body]):
                    body += 1
                if body >= len(lines):
                    print(f"{path}:{start + 1}: could not find where this function's body starts; convert by hand")
                    i = start + 1
                    continue
            end = body + 1
            while end < len(lines) and lines[end] != "}":
                end += 1
            chunk = range(start, end)
            if any("GUIDE." in lines[k] for k in chunk):
                if any(re.search(r"\bconst g\b|\(g\)|\bg =>|, g\b", lines[k]) for k in chunk):
                    print(f"{path}:{start + 1}: a `g` is already in scope; convert by hand")
                else:
                    for k in chunk:
                        if k < body + 1:
                            continue
                        out[k] = re.sub(r"\bGUIDE\.", "g.", to_card(lines[k]))
                    for k in range(start, body + 1):
                        if "GUIDE." in lines[k]:
                            print(f"{path}:{k + 1}: GUIDE in the signature (a default value); move it into the body by hand")
                    inserts.append(body + 1)
                    converted += 1
            i = end + 1
            continue
        i += 1
    for at in reversed(inserts):
        out.insert(at, "  const g = useGuide();")
    text = "\n".join(out)
    if converted and not re.search(r"^import \{[^}]*\buseGuide\b[^}]*\} from", text, re.M):
        rel = "./useGuide" if "/design/guide/" in path else "@mobile/design/guide/useGuide"
        imports = [m.end() for m in re.finditer(r"^import [^;]+;\n", text, re.M)]
        at = imports[-1] if imports else 0
        text = text[:at] + f'import {{ useGuide }} from "{rel}";\n' + text[at:]
    text = tidy_imports(text)
    open(path, "w").write(text)
    left = [n + 1 for n, line in enumerate(text.split("\n")) if re.search(r"\bGUIDE\.", line) and not line.lstrip().startswith(("import", "//", "*", "/*"))]
    print(f"{path}: {converted} functions converted; GUIDE. left on lines {left}" if left else f"{path}: {converted} functions converted; none left")


for file in sys.argv[1:]:
    convert(file)
