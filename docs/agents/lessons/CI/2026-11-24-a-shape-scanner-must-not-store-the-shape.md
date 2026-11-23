# A shape scanner must not store the shape

- Lesson: Build token-shape needles by concatenation, and reject any reviewer source that contains the contiguous shape.
- Why: A scanner that stores sk-ant-, ghp_ or eyJ as one string is itself a hit, and a scanner that omits GitHub tokens, PEM banners and JWTs misses them in a verdict. The tests github tokens, a pem banner, and a jwt shape are secrets and review sources do not contain a contiguous key prefix fail if either side slips.
- Source: #6969
