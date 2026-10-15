// The Node control variables that the W1 S5 kit refuses and keeps out of every child. Under NODE_DEBUG, Node prints
// each child's spawn options to stderr: the child's stdin, which can hold the rotated secret, and its env, which can
// hold a Railway token. NODE_OPTIONS loads flags and code into this process and into every Node child, wrangler
// among them. Both are refused when set to any non-empty value, and both are dropped from every child environment.
// A denylist of Node flags cannot cover every flag that writes or loads, so the kit refuses the whole variable.

const REFUSALS = Object.freeze({
  NODE_DEBUG: "NODE_DEBUG is set: unset it, since Node can print each child's stdin and environment to stderr",
  NODE_OPTIONS: "NODE_OPTIONS is set: unset it, since it can load flags and code into this process and every child",
});

export const NODE_CONTROL_VARS = Object.freeze(Object.keys(REFUSALS));

/**
 * The refusal text for the first control variable that is set to a non-empty value, or null. The value is never
 * part of the text.
 */
export function nodeControlRefusal(env = {}) {
  for (const name of NODE_CONTROL_VARS) {
    if (typeof env[name] === "string" && env[name] !== "") return REFUSALS[name];
  }
  return null;
}

/** A copy of an environment without the control variables, for a child process. */
export function withoutNodeControl(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !NODE_CONTROL_VARS.includes(key)));
}
