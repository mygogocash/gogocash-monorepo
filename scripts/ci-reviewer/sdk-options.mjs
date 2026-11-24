/** Model choice, the per-review caps, the pinned SDK install, and the SDK options: the model gets no tool. */

import fs from 'node:fs';
import path from 'node:path';

import { OPUS_CAP_CENTS, SONNET_CAP_CENTS } from './accounts.mjs';
import { BRIEF_CAP } from './prompt.mjs';

const SDK_NAME = '@anthropic-ai/claude-agent-sdk';
const SDK_VERSION = '0.3.325';
export const SDK_SPEC = `${SDK_NAME}@${SDK_VERSION}`;
/**
 * The content of the SDK and of each of its platform packages: the sha512 the
 * registry gives for the tarball of version 0.3.325, read on 24 Nov 2026. npm
 * checks every tarball it unpacks against the value the registry names, and
 * writes that value beside the package. So a package whose value is not the
 * one here was not built from the tarball that was read and pinned.
 */
const SDK_INTEGRITY = new Map([
  [SDK_NAME, 'sha512-MhSm2Fhk3DA/hhjdCKXDZWlnykpPWJjX42SogllAHMplY9ZKT+Ltb8QPtQxpe225Imfs4A8IKaNE4biivA+fHg=='],
  [`${SDK_NAME}-linux-x64`, 'sha512-wXEWbDmNYiorY5EKASYjvQct8zHShUPmAS9N/IAsgPA/cx2vsOFqPQw8jRQKeaW6AmFgx7k/Wf7THalNXbMEkQ=='],
  [`${SDK_NAME}-linux-arm64`, 'sha512-28oVrCEN6M6MJP8Od4SK/scal1QdLbn5Sci+qL8j55l6csHtPeUYF9zdjWLniFKph43pejfZf5te/Vf/bwehkw=='],
  [`${SDK_NAME}-linux-x64-musl`, 'sha512-BHewYUTd7mDLR5iHTVt6Q28gJKLC5C24b1H3NM0qGt9dxnjVUh1Lza52GzHY2Rb9hAPQymLSXWuVh1OFoFQatA=='],
  [`${SDK_NAME}-linux-arm64-musl`, 'sha512-72y6QNRZC4eMCxne/wNsuwNHsViSkgFKlYMCUVXxmiR9gpIMd3rf++oJMIsSuEAQqzqT7jwCrdtibv6R4bx5PA=='],
  [`${SDK_NAME}-darwin-arm64`, 'sha512-0u8bTug2zH+zWE8CMiFrm/ldmH20uA9B/zhXpI7ATHFJnpPMdwTqE56CFM0m3LOwnNum0jpRn7XV1dn6Pf2pqA=='],
  [`${SDK_NAME}-darwin-x64`, 'sha512-HD3YRFyM5H5QH2usS/WD6gobk3BEp2jq9dKyrkhAVdQIqFMlrcSrRhGA0i3R1IOLxtPAYkmDGepZ62k1kMOW9Q=='],
  [`${SDK_NAME}-win32-x64`, 'sha512-pjqVL++V/2oMJ6u1HdB608bcTUvzts1e8hX93Q8khasy2JB+R823bnvpQapcOurOWB3+v1X2JXIjXyWcGPJCQQ=='],
  [`${SDK_NAME}-win32-arm64`, 'sha512-NH3I2o105oKK8lfJ5RlzCp+YTZn3qncwQ1xSzQ4jqn7LUddThIidpFU7B+TKQxh1X9eayAp7EtrBQ36mXflQwQ=='],
]);

/**
 * One turn. The SDK counts one turn for each round of tool calls and one for
 * the final answer. A review has no tool, so the answer is its only turn.
 *
 * One turn is not one request. The CLI of this SDK asks again, with the whole
 * input, when an answer is cut at the output limit (up to three times) and
 * when an answer is a refusal (once). This option stops neither. What bounds
 * the cost of a review is the budget, in `reviewBounds` below.
 */
const MAX_TURNS = 1;

/**
 * Every built-in name of claude-agent-sdk 0.3.325. `tools: []` already takes
 * them all out of the model's context. This list is the second layer: a bare
 * name in `disallowedTools` removes the tool and denies every call to it.
 */
const BUILTIN_TOOL_NAMES = [
  'Agent',
  'Artifact',
  'AskUserQuestion',
  'Bash',
  'ClaudeDesign',
  'CronCreate',
  'CronDelete',
  'CronList',
  'Edit',
  'EndConversation',
  'EnterPlanMode',
  'EnterWorktree',
  'ExitPlanMode',
  'ExitWorktree',
  'Glob',
  'Grep',
  'ListAgents',
  'ListMcpResourcesTool',
  'LSP',
  'Monitor',
  'NotebookEdit',
  'OfferChromeSetup',
  'PowerShell',
  'Projects',
  'propose_skills',
  'ProposeGoal',
  'PushNotification',
  'Read',
  'ReadMcpResourceDirTool',
  'ReadMcpResourceTool',
  'ReadNotifications',
  'RefreshMcpTools',
  'RemoteTrigger',
  'ReportFindings',
  'ScheduleWakeup',
  'SendFeedback',
  'SendMessage',
  'SendUserFile',
  'SendUserMessage',
  'ShareOnboardingGuide',
  'ShowOnboardingRolePicker',
  'Skill',
  'SubagentHandback',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskStop',
  'TaskUpdate',
  'TodoWrite',
  'ToolSearch',
  'WaitForMcpServers',
  'WebFetch',
  'WebSearch',
  'Workflow',
  'Write',
];

const SONNET_PATH = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[^/]+)$/;
const RECORDED_PATH = /(?:^|\/)recorded(?:\/|$)/;

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
/** The models a review runs on. The post job accepts an account line that names one of them. */
export const REVIEW_MODELS = [OPUS, SONNET];

export function chooseModel(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return OPUS;
  const sonnet = paths.every((item) => SONNET_PATH.test(item) || RECORDED_PATH.test(item));
  return sonnet ? SONNET : OPUS;
}

/**
 * The most one review can cost, in money.
 *
 * One request:
 * - The input is at most the user message and the brief at their caps. A token
 *   is at least one byte of text, so that many bytes are at most that many
 *   tokens. The allowance is for what the CLI itself adds to a request.
 * - The output, thinking included, is at most MAX_OUTPUT_TOKENS: the runner
 *   sets the limit the CLI keeps for one request.
 * - Prompt caching is off, so the input is billed at the list price and never
 *   at the higher price of a cache write.
 *
 * One review can be more than one request (see MAX_TURNS). Two facts of the
 * pinned CLI bound it, both measured on 24 Nov 2026:
 * - It starts a request only while the cost it has counted is under the
 *   budget. So everything before the last request costs less than the budget.
 * - A later request sends the earlier answers again as input. What is sent
 *   again was billed as output before, so it is at most the budget divided by
 *   the price of output. The second allowance is for the few lines the CLI
 *   adds each time it asks again.
 *
 * So a review costs less than the budget plus the worst case of one later
 * request. The budget is the worst case of the first request: an answer that
 * is whole is then never thrown away for its cost. The message caps below
 * are set so that this sum is inside the per-review cap of each model, and
 * the cap means what it says.
 *
 * One thing is outside that sum, because the CLI does not count it: a request
 * that broke off with no answer of the API (a dropped connection) and was
 * sent again. The API may have billed it. The runner bills each one at the
 * worst case of one later request, and the CLI is told to try again at most
 * MAX_RETRIES times, so there are at most that many and one more.
 *
 * The prices are Anthropic's list prices in US cents for a million tokens,
 * read on 24 Nov 2026. Neither model has a higher price for a long prompt.
 */
const SDK_ALLOWANCE_TOKENS = 4096;
const MAX_OUTPUT_TOKENS = 32000;
/** How often the CLI may send a failed request again. Its own default is 10. */
const MAX_RETRIES = 2;
const OPUS_PRICE = { input: 400, output: 2000 };
const SONNET_PRICE = { input: 200, output: 1000 };
/** At most this many bytes in the whole user message of a review on Opus: 380 KB. */
const OPUS_MESSAGE_CAP = 380 * 1024;
/** At most this many bytes in the whole user message of a review on Sonnet: 156 KB. */
const SONNET_MESSAGE_CAP = 156 * 1024;

/** The worst case of one request in whole cents, rounded up, never down. */
function requestCents(inputTokens, price) {
  return Math.ceil((inputTokens * price.input + MAX_OUTPUT_TOKENS * price.output) / 1000000);
}

/**
 * The bounds of one review at one price. `holdCents` is what must still be
 * free in the day before a review starts, and what a review is billed when no
 * cost can be read: the per-review cap, or the worst case of a review if
 * that were ever more. So a day never starts a review it cannot cover.
 */
function reviewBounds(price, capCents, messageCap) {
  const maxInputTokens = messageCap + BRIEF_CAP + SDK_ALLOWANCE_TOKENS;
  const firstRequestCents = requestCents(maxInputTokens, price);
  const budgetCents = firstRequestCents;
  const resentTokens = Math.floor((budgetCents * 1000000) / price.output);
  const laterInputTokens = maxInputTokens + resentTokens + SDK_ALLOWANCE_TOKENS;
  const laterRequestCents = requestCents(laterInputTokens, price);
  const worstCaseCents = budgetCents + laterRequestCents;
  return {
    maxMessageBytes: messageCap,
    maxInputTokens,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    maxRetries: MAX_RETRIES,
    firstRequestCents,
    laterInputTokens,
    laterRequestCents,
    budgetCents,
    maxBudgetUsd: budgetCents / 100,
    worstCaseCents,
    holdCents: Math.max(capCents, worstCaseCents),
  };
}

/** The limits of one review on one model. */
export function modelCaps(model) {
  if (model === SONNET) {
    return {
      timeoutMs: 8 * 60 * 1000,
      capCents: SONNET_CAP_CENTS,
      ...reviewBounds(SONNET_PRICE, SONNET_CAP_CENTS, SONNET_MESSAGE_CAP),
    };
  }
  return {
    timeoutMs: 12 * 60 * 1000,
    capCents: OPUS_CAP_CENTS,
    ...reviewBounds(OPUS_PRICE, OPUS_CAP_CENTS, OPUS_MESSAGE_CAP),
  };
}

/**
 * No install script runs and no peer is resolved or installed. The SDK names
 * three peers by open range. It loads none of them, and a range can resolve to
 * a package published today. What is left is pinned exactly.
 */
export function planSdkInstall(dir) {
  return {
    command: 'npm',
    args: [
      'install',
      '--ignore-scripts',
      '--omit=peer',
      '--legacy-peer-deps',
      '--no-audit',
      '--no-fund',
      '--prefix',
      dir,
      SDK_SPEC,
    ],
    cwd: dir,
  };
}

function packageFolders(modules) {
  const found = [];
  for (const entry of fs.readdirSync(modules, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory()) return null;
    if (!entry.name.startsWith('@')) {
      found.push(entry.name);
      continue;
    }
    for (const child of fs.readdirSync(path.join(modules, entry.name), { withFileTypes: true })) {
      if (!child.isDirectory()) return null;
      found.push(`${entry.name}/${child.name}`);
    }
  }
  return found;
}

/**
 * True when a package folder holds only files and folders, and nothing in it,
 * at any depth, is named node_modules. npm puts a package it resolved for
 * another one in <package>/node_modules, and Node loads from a node_modules
 * folder beside any file that imports. A link is refused as well: npm writes
 * none into a package, and one could lead to a folder this check never reads.
 */
function holdsNoNestedPackage(folder) {
  const pending = [folder];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules') return false;
      if (entry.isDirectory()) pending.push(path.join(current, entry.name));
      else if (!entry.isFile()) return false;
    }
  }
  return true;
}

/** The value npm wrote beside one package: the sha512 of the tarball it unpacked. */
function recordedIntegrity(lock, name) {
  const packages = Object.getOwnPropertyDescriptor(lock ?? {}, 'packages')?.value;
  const entry = Object.getOwnPropertyDescriptor(packages ?? {}, `node_modules/${name}`)?.value;
  return Object.getOwnPropertyDescriptor(entry ?? {}, 'integrity')?.value;
}

/**
 * True when the folder holds the pinned SDK, any of its platform packages at
 * the same version, and no other package: not beside them, and not nested
 * inside one of them. Each package must also be the content that was pinned:
 * the sha512 npm recorded for it is the one written above. The check reads
 * what is on disk, so it does not depend on how npm read its flags.
 */
export function sdkInstallIsPinned(dir) {
  try {
    const modules = path.join(dir, 'node_modules');
    const names = packageFolders(modules);
    if (!names || !names.includes(SDK_NAME)) return false;
    const lock = JSON.parse(fs.readFileSync(path.join(modules, '.package-lock.json'), 'utf8'));
    for (const name of names) {
      // Only the SDK and its own platform packages have a pinned content.
      const pinned = SDK_INTEGRITY.get(name);
      if (pinned === undefined || recordedIntegrity(lock, name) !== pinned) return false;
      const manifest = JSON.parse(fs.readFileSync(path.join(modules, name, 'package.json'), 'utf8'));
      if (manifest?.name !== name || manifest?.version !== SDK_VERSION) return false;
      if (!holdsNoNestedPackage(path.join(modules, name))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The answer to every permission request: no. With no tool in the model's
 * context nothing should ever ask. If something does, it is refused here, by
 * the name of nothing: the tool and its input are not read.
 */
async function denyEveryTool() {
  return { behavior: 'deny', message: 'This review has no tools.' };
}

/**
 * The options of the one model call. The model is handed text and returns
 * text: no built-in tool, no MCP server, no settings file, no skill, plugin
 * or subagent, and one turn. The caller chooses only the folder, the
 * environment, the model, the budget, the abort signal and the brief.
 *
 * `verbatimPrompts` tells the CLI that the user message was not typed by a
 * user: it is sent as written. Without it the CLI reads the message for
 * `@` mentions and slash commands, and copies every mention it finds into a
 * message of its own after the user message, outside every marked block. The
 * message holds text of the pull request, so nothing in it may be read as a
 * command to the CLI.
 */
export function buildSdkOptions({ cwd, env, model, abortController, maxBudgetUsd, systemPrompt }) {
  return {
    cwd,
    tools: [],
    allowedTools: [],
    disallowedTools: [...BUILTIN_TOOL_NAMES],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    skills: [],
    plugins: [],
    agents: {},
    permissionMode: 'default',
    verbatimPrompts: true,
    canUseTool: denyEveryTool,
    effort: 'medium',
    env,
    model,
    maxTurns: MAX_TURNS,
    maxBudgetUsd,
    abortController,
    systemPrompt,
    settings: {
      permissions: {
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        disableBypassPermissionsMode: 'disable',
      },
    },
  };
}
