/** Model choice and the read-only Claude Agent SDK options. */

import fs from 'node:fs';
import path from 'node:path';

import { OPUS_CAP_CENTS, SONNET_CAP_CENTS } from './accounts.mjs';

export const TOOLS = ['Read', 'Grep', 'Glob'];
const SDK_NAME = '@anthropic-ai/claude-agent-sdk';
const SDK_VERSION = '0.3.325';
export const SDK_SPEC = `${SDK_NAME}@${SDK_VERSION}`;
/** The platform packages are the SDK's own optional dependencies, pinned to its version. */
const SDK_PLATFORM = /^@anthropic-ai\/claude-agent-sdk-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Built-in names from claude-agent-sdk 0.3.325, minus the allow-list. */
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

export function disallowedBuiltinTools() {
  return BUILTIN_TOOL_NAMES.filter((name) => !TOOLS.includes(name));
}

const SONNET_PATH = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[^/]+)$/;
const RECORDED_PATH = /(?:^|\/)recorded(?:\/|$)/;

export function chooseModel(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return 'claude-opus-5-5';
  const sonnet = paths.every((item) => SONNET_PATH.test(item) || RECORDED_PATH.test(item));
  return sonnet ? 'claude-sonnet-5-5' : 'claude-opus-5-5';
}

export function modelCaps(model) {
  if (model === 'claude-sonnet-5-5') {
    return {
      maxTurns: 20,
      timeoutMs: 8 * 60 * 1000,
      maxBudgetUsd: SONNET_CAP_CENTS / 100,
      capCents: SONNET_CAP_CENTS,
    };
  }
  return {
    maxTurns: 30,
    timeoutMs: 12 * 60 * 1000,
    maxBudgetUsd: OPUS_CAP_CENTS / 100,
    capCents: OPUS_CAP_CENTS,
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

export function buildSdkOptions({
  cwd,
  env,
  model,
  canUseTool,
  abortController,
  maxTurns,
  maxBudgetUsd,
  systemPrompt,
}) {
  return {
    cwd,
    tools: TOOLS,
    allowedTools: [...TOOLS],
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {},
    skills: [],
    plugins: [],
    permissionMode: 'default',
    effort: 'medium',
    env,
    model,
    maxTurns,
    maxBudgetUsd,
    canUseTool,
    abortController,
    systemPrompt,
    disallowedTools: disallowedBuiltinTools(),
    agents: {},
    settings: {
      permissions: {
        allow: [...TOOLS],
        ask: [...TOOLS],
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        disableBypassPermissionsMode: 'disable',
      },
    },
  };
}
