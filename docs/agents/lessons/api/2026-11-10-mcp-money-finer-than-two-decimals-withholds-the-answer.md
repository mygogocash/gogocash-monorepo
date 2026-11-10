# MCP money finer than two decimals withholds the whole answer

- Lesson: When an admin MCP / WebMCP projector cuts money to two decimals, reject a value finer than two decimal places and withhold the whole answer. Do not pass an uncut float through.
- Why: Passing the uncut float would leak a precision the page never shows, and a half-cut answer would still expose the raw figure.
- Source: #6039 security review (Low, MCP money precision)
