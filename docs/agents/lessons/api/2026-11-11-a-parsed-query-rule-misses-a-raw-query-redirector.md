# A parsed query rule misses a raw query redirector

- Lesson: A rule that reads parsed query keys misses a redirector whose raw query is the target, because a delimiter in the userinfo splits the key.
- Why: The raw text is read with no cap, and both `validate` and `defaultMessage` read it, so one value can ask for hundreds of hosts (a 4 KB value made 678 host asks, and a 256 KB body cost 1.23 seconds, or 2.48 seconds when each value ends in a partner link).
- Source: #6104
