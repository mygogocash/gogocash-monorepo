# Decoy a two-sided range between two wanted ids

- Lesson: When a fix moves an unknown-id probe below the stored rows, re-run a two-sided range widening of each list read (`$gte` the smallest id, `$lte` the largest). The assertion that the range skips an id no row has stops seeing that range once the unknown id sorts below the listed row, and only a decoy stored between two wanted ids still kills it.
- Why: On #6858 those two-sided range mutants fell from 2 MongoDB kills to 1 at b75e0852d3 after the probe moved below the stored rows, and a decoy between two wanted ids still killed them.
- Source: #6858 (two-sided range), 21 Nov 2026
