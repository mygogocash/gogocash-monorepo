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

Usage: python3 guide-dark-codemod.py <file.tsx> [...]
       python3 guide-dark-codemod.py --styles <file.tsx> [...]

--styles turns a module-level `const styles = StyleSheet.create({...})` that
reads GUIDE into `createStyles(g)`, and gives every component that reads
`styles.` a `const styles = useGuideStyles(createStyles);`. A lowercase
function reading styles is flagged (a hook there would break the rules).
"""
import re
import sys

FUNC_START = re.compile(r"^(export )?(default )?(function [A-Za-z0-9_]+|const [A-Za-z0-9_]+ = (forwardRef|memo)\b.*\(function )")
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
            wrapped = re.match(r"^(export )?const [A-Za-z0-9_]+ = (forwardRef|memo)", first)
            if re.search(r"\)(: .+)? \{$", first) and (wrapped or first.count("(") == first.count(")")):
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
            # `}` closes a function; `});` / `}));` close one wrapped in forwardRef or memo.
            while end < len(lines) and not re.match(r"^\}(\)+;?)?$", lines[end]):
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
        # With the other @mobile imports, ahead of the folder's own ./ imports.
        mobile = [m.end() for m in re.finditer(r"^import [^;]+ from \"@mobile/[^\"]+\";\n", text, re.M)]
        at = (mobile or imports or [0])[-1]
        text = text[:at] + f'import {{ useGuide }} from "{rel}";\n' + text[at:]
    text = tidy_imports(text)
    open(path, "w").write(text)
    left = [n + 1 for n, line in enumerate(text.split("\n")) if re.search(r"\bGUIDE\.", line) and not line.lstrip().startswith(("import", "//", "*", "/*"))]
    print(f"{path}: {converted} functions converted; GUIDE. left on lines {left}" if left else f"{path}: {converted} functions converted; none left")


def body_span(lines, start):
    first = lines[start].rstrip()
    wrapped = re.match(r"^(export )?const [A-Za-z0-9_]+ = (forwardRef|memo)", first)
    if re.search(r"\)(: .+)? \{$", first) and (wrapped or first.count("(") == first.count(")")):
        body = start
    else:
        body = start + 1
        while body < len(lines) and not re.match(r"^[})].*\)(: .+)? \{$", lines[body]):
            body += 1
        if body >= len(lines):
            return None
    end = body + 1
    while end < len(lines) and not re.match(r"^\}(\)+;?)?$", lines[end]):
        end += 1
    return body, end


def convert_styles(path: str) -> None:
    text = open(path).read()
    m = re.search(r"^const styles = StyleSheet\.create\(\{\n(.*?)^\}\);\n", text, re.M | re.S)
    if not m or "GUIDE." not in m.group(1):
        print(f"{path}: no module styles reading GUIDE")
        return
    inner = "\n".join(re.sub(r"\bGUIDE\.", "g.", to_card(line)) for line in m.group(1).split("\n"))
    text = text[: m.start()] + "const createStyles = (g: GuidePalette) =>\n  StyleSheet.create({\n" + "\n".join(("  " + l) if l else l for l in inner.split("\n")) + "  });\n" + text[m.end():]
    lines = text.split("\n")
    inserts = []
    i = 0
    while i < len(lines):
        if FUNC_START.match(lines[i]):
            span = body_span(lines, i)
            if not span:
                print(f"{path}:{i + 1}: could not find this function's body; convert by hand")
                i += 1
                continue
            body, end = span
            if any(re.search(r"\bstyles\.", lines[k]) for k in range(body + 1, end)):
                name = re.search(r"function ([A-Za-z0-9_]+)", lines[i])
                if name and name.group(1)[0].islower() and not name.group(1).startswith("use"):
                    print(f"{path}:{i + 1}: {name.group(1)} reads styles but is not a component; convert by hand")
                else:
                    inserts.append(body + 1)
            i = end + 1
            continue
        if re.search(r"\bstyles\.", lines[i]) and not lines[i].startswith(" "):
            print(f"{path}:{i + 1}: styles read at module level; convert by hand")
        i += 1
    for at in reversed(inserts):
        lines.insert(at, "  const styles = useGuideStyles(createStyles);")
    text = "\n".join(lines)
    if re.search(r"^import \{([^}]*)\} from \"(@mobile/design/guide|\.)/useGuide\";", text, re.M):
        text = re.sub(r"^import \{([^}]*)\} from (\"(?:@mobile/design/guide|\.)/useGuide\");", lambda mm: "import { " + ", ".join(sorted(set([n.strip() for n in mm.group(1).split(",") if n.strip()] + ["useGuideStyles"]))) + " } from " + mm.group(2) + ";", text, count=1, flags=re.M)
    else:
        mobile = [mm.end() for mm in re.finditer(r"^import [^;]+ from \"@mobile/[^\"]+\";\n", text, re.M)]
        at = mobile[-1] if mobile else 0
        text = text[:at] + 'import { useGuideStyles } from "@mobile/design/guide/useGuide";\n' + text[at:]
    tokens = re.search(r"^import \{([^}]*)\} from (\"[^\"]*guideTokens\");", text, re.M)
    if tokens:
        names = [n.strip() for n in tokens.group(1).split(",") if n.strip()]
        if "type GuidePalette" not in names:
            names.append("type GuidePalette")
        text = text[: tokens.start()] + "import { " + ", ".join(names) + " } from " + tokens.group(2) + ";" + text[tokens.end():]
    else:
        mobile = [mm.end() for mm in re.finditer(r"^import [^;]+ from \"@mobile/[^\"]+\";\n", text, re.M)]
        at = mobile[-1] if mobile else 0
        text = text[:at] + 'import type { GuidePalette } from "@mobile/design/guide/guideTokens";\n' + text[at:]
    text = tidy_imports(text)
    open(path, "w").write(text)
    print(f"{path}: styles now built per theme; {len(inserts)} components read them")


args = sys.argv[1:]
if args and args[0] == "--styles":
    for file in args[1:]:
        convert_styles(file)
else:
    for file in args:
        convert(file)
