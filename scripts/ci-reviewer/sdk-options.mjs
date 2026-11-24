/** Model choice, the per-review caps, the pinned SDK install, and the SDK options: the model gets no tool. */

import fs from 'node:fs';
import path from 'node:path';

import { OPUS_CAP_CENTS, SONNET_CAP_CENTS } from './accounts.mjs';
import { BRIEF_CAP, MESSAGE_CAP } from './prompt.mjs';

const SDK_NAME = '@anthropic-ai/claude-agent-sdk';
const SDK_VERSION = '0.3.325';
export const SDK_SPEC = `${SDK_NAME}@${SDK_VERSION}`;
/** The platform packages are the SDK's own optional dependencies, pinned to its version. */
const SDK_PLATFORM = /^@anthropic-ai\/claude-agent-sdk-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * One turn. The SDK counts one turn for each round of tool calls and one for
 * the final answer. A review has no tool, so the answer is its only turn, and
 * a second one is never given.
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
 * The worst case of one model call, in money.
 *
 * - The input is at most the user message and the brief at their caps. A token
 *   is at least one byte of text, so that many bytes are at most that many
 *   tokens. The allowance is for what the SDK itself adds to a request.
 * - The output, thinking included, is at most MAX_OUTPUT_TOKENS: the runner
 *   sets the limit the CLI keeps for one request.
 * - Prompt caching is off, so the input is billed at the list price and never
 *   at the higher price of a cache write.
 *
 * The prices are Anthropic's list prices in US cents for a million tokens,
 * read on 24 Nov 2026. Neither model has a higher price for a long prompt.
 */
const SDK_ALLOWANCE_TOKENS = 4096;
const MAX_INPUT_TOKENS = MESSAGE_CAP + BRIEF_CAP + SDK_ALLOWANCE_TOKENS;
const MAX_OUTPUT_TOKENS = 32000;
const OPUS_PRICE = { input: 400, output: 2000 };
const SONNET_PRICE = { input: 200, output: 1000 };

/**
 * The bounds of one call at one price. The worst case is rounded up to a
 * whole cent, never down. `holdCents` is what must still be free in the day
 * before a review starts, and what a review is billed when no cost can be
 * read: the per-review cap, or the worst case of one call when that is more.
 * So a day never starts a call it cannot cover.
 */
function oneCall(price, capCents) {
  const worstCaseCents = Math.ceil((MAX_INPUT_TOKENS * price.input + MAX_OUTPUT_TOKENS * price.output) / 1000000);
  return {
    maxInputTokens: MAX_INPUT_TOKENS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    worstCaseCents,
    holdCents: Math.max(capCents, worstCaseCents),
  };
}

/** The limits of one review on one model. */
export function modelCaps(model) {
  if (model === SONNET) {
    return {
      timeoutMs: 8 * 60 * 1000,
      maxBudgetUsd: SONNET_CAP_CENTS / 100,
      capCents: SONNET_CAP_CENTS,
      ...oneCall(SONNET_PRICE, SONNET_CAP_CENTS),
    };
  }
  return {
    timeoutMs: 12 * 60 * 1000,
    maxBudgetUsd: OPUS_CAP_CENTS / 100,
    capCents: OPUS_CAP_CENTS,
    ...oneCall(OPUS_PRICE, OPUS_CAP_CENTS),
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

/**
 * True when the folder holds the pinned SDK, any of its platform packages at
 * the same version, and no other package: not beside them, and not nested
 * inside one of them. The check reads what is on disk, so it does not depend
 * on which npm ran or on how it read its flags.
 */
export function sdkInstallIsPinned(dir) {
  try {
    const modules = path.join(dir, 'node_modules');
    const names = packageFolders(modules);
    if (!names || !names.includes(SDK_NAME)) return false;
    for (const name of names) {
      if (name !== SDK_NAME && !SDK_PLATFORM.test(name)) return false;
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
