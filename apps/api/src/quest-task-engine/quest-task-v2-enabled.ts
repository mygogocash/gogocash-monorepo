/**
 * Switch for quest task v2. Only `true`, ignoring case and surrounding spaces,
 * turns it on; `1` and unset keep it off. Read on every call, never at module
 * load, so a variable change needs no deploy.
 */
export function isQuestTaskV2Enabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.QUEST_TASK_V2_ENABLED?.trim().toLowerCase() === 'true';
}
