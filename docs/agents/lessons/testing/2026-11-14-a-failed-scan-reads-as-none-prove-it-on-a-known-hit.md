# A scan that errors reads as "none": prove it flags a known hit before you trust a clean result

- Lesson: Before you report "no non-ASCII, no em-dash, no match" from a grep, run the same command on one input that must match, and read its exit status. On macOS, BSD grep has no `-P`, and `LC_ALL=C grep -E '[^[:print:][:space:]]'` does not flag UTF-8 bytes, so count bytes above 127 with `python3 -I` instead.
- Why: In #5494 the first scan used `grep -P`, which failed with "invalid option", and the `|| echo "(none)"` after it printed a clean verdict anyway. The second scan matched nothing on a real em-dash as well. Only the Python check flagged the known dash first and then reported zero bytes in the diff.
- Source: #5494 (the closeout held-ticket guard)
