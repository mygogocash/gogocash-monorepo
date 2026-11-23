/** Model choice and the read-only Claude Agent SDK options. */

import { OPUS_CAP_CENTS, SONNET_CAP_CENTS } from './accounts.mjs';

export const TOOLS = ['Read', 'Grep', 'Glob'];
export const SDK_SPEC = '@anthropic-ai/claude-agent-sdk@0.3.325';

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

export function planSdkInstall(dir) {
  return {
    command: 'npm',
    args: ['install', '--ignore-scripts', '--prefix', dir, SDK_SPEC],
    cwd: dir,
  };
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
