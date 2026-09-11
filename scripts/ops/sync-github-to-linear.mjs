#!/usr/bin/env node

/**
 * sync-github-to-linear.mjs
 * Syncs open GitHub issues from mygogocash/gogocash-monorepo to Linear (GGC team).
 *
 * Usage:
 *   node scripts/ops/sync-github-to-linear.mjs --dry-run
 *   LINEAR_API_KEY="lin_api_..." node scripts/ops/sync-github-to-linear.mjs
 */

import { execSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const REPO = 'mygogocash/gogocash-monorepo';
export const LINEAR_GRAPHQL_ENDPOINT = 'https://api.linear.app/graphql';

export async function linearGraphQL(query, variables, apiKey) {
  const response = await fetch(LINEAR_GRAPHQL_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: apiKey,
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Linear API HTTP ${response.status}: ${errorText}`);
  }

  const json = await response.json();
  if (json.errors && json.errors.length > 0) {
    throw new Error(`Linear GraphQL Error: ${json.errors.map((e) => e.message).join(', ')}`);
  }
  return json.data;
}

export function fetchGitHubIssues() {
  const cmd = `gh issue list --repo ${REPO} --state open --limit 100 --json number,title,body,labels,url,createdAt,updatedAt`;
  try {
    const stdout = execSync(cmd, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (err) {
    throw new Error(`Failed to fetch GitHub issues via gh CLI: ${err.message}`);
  }
}

export function mapPriority(labels = []) {
  const labelNames = labels.map((l) => (typeof l === 'string' ? l : l.name).toLowerCase());
  if (labelNames.includes('p1') || labelNames.includes('urgent') || labelNames.includes('critical')) {
    return 1; // Urgent / High
  }
  if (labelNames.includes('p2') || labelNames.includes('high')) {
    return 2; // Medium-High
  }
  if (labelNames.includes('p3') || labelNames.includes('low')) {
    return 4; // Low
  }
  return 3; // Normal
}

export function formatIssuePayload(ghIssue, teamId) {
  const ghTag = `GH #${ghIssue.number}`;
  const priority = mapPriority(ghIssue.labels);
  const description = `${ghIssue.body || 'No description provided.'}\n\n---\n*Synced from GitHub: [${ghTag}](${ghIssue.url})*`;

  return {
    teamId,
    title: `[${ghTag}] ${ghIssue.title}`,
    description,
    priority,
  };
}

export function isIssueDuplicate(ghIssue, existingIssues = []) {
  const ghTag = `GH #${ghIssue.number}`;
  return existingIssues.some(
    (li) =>
      li.title?.includes(ghTag) ||
      (li.description && (li.description.includes(ghIssue.url) || li.description.includes(ghTag)))
  );
}

export async function runSync({ apiKey, isDryRun = false }) {
  console.log(`[sync-github-to-linear] Fetching open issues from GitHub (${REPO})...`);
  const ghIssues = fetchGitHubIssues();
  console.log(`[sync-github-to-linear] Found ${ghIssues.length} open issues on GitHub.`);

  if (!apiKey && !isDryRun) {
    throw new Error('LINEAR_API_KEY is not set');
  }

  if (isDryRun) {
    console.log('\n--- DRY RUN MODE ---');
    console.log(`Would process ${ghIssues.length} issues:`);
    for (const issue of ghIssues) {
      const labels = issue.labels.map((l) => (typeof l === 'string' ? l : l.name)).join(', ');
      console.log(`  - #${issue.number} [Priority ${mapPriority(issue.labels)}]: ${issue.title} (${labels || 'no labels'})`);
    }
    console.log('\nDry run complete. No issues were created in Linear.');
    return { created: 0, skipped: 0, total: ghIssues.length, dryRun: true };
  }

  // Live execution
  console.log('[sync-github-to-linear] Connecting to Linear GraphQL API...');
  const teamsData = await linearGraphQL(
    `query {
      teams {
        nodes {
          id
          name
          key
        }
      }
    }`,
    {},
    apiKey
  );

  const teams = teamsData?.teams?.nodes || [];
  const ggcTeam = teams.find((t) => t.key === 'GGC') || teams[0];

  if (!ggcTeam) {
    throw new Error('No Linear team found in workspace.');
  }

  console.log(`[sync-github-to-linear] Target Linear team: ${ggcTeam.name} (${ggcTeam.key} - ${ggcTeam.id})`);

  console.log('[sync-github-to-linear] Querying existing Linear issues for deduplication...');
  const existingData = await linearGraphQL(
    `query($teamId: String!) {
      team(id: $teamId) {
        issues(first: 250) {
          nodes {
            id
            identifier
            title
            description
          }
        }
      }
    }`,
    { teamId: ggcTeam.id },
    apiKey
  );

  const existingIssues = existingData?.team?.issues?.nodes || [];
  console.log(`[sync-github-to-linear] Found ${existingIssues.length} existing issues in Linear.`);

  let createdCount = 0;
  let skippedCount = 0;

  for (const ghIssue of ghIssues) {
    if (isIssueDuplicate(ghIssue, existingIssues)) {
      console.log(`  ⏭️  Skip #${ghIssue.number} (already present in Linear)`);
      skippedCount++;
      continue;
    }

    const payload = formatIssuePayload(ghIssue, ggcTeam.id);
    const createMutation = `
      mutation CreateIssue($input: IssueCreateInput!) {
        issueCreate(input: $input) {
          success
          issue {
            id
            identifier
            title
            url
          }
        }
      }
    `;

    const result = await linearGraphQL(createMutation, { input: payload }, apiKey);

    if (result.issueCreate?.success) {
      const created = result.issueCreate.issue;
      console.log(`  ✅ Created ${created.identifier}: ${created.title} (${created.url})`);
      createdCount++;
    } else {
      console.error(`  ❌ Failed to create issue for GH #${ghIssue.number}`);
    }
  }

  console.log(`\n[sync-github-to-linear] Complete! Created: ${createdCount}, Skipped: ${skippedCount}, Total: ${ghIssues.length}`);
  return { created: createdCount, skipped: skippedCount, total: ghIssues.length, dryRun: false };
}

// Auto-run if called directly
const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  const isDryRun = process.argv.includes('--dry-run');
  const apiKey = process.env.LINEAR_API_KEY;

  if (!apiKey && !isDryRun) {
    console.error('\n❌ ERROR: LINEAR_API_KEY is not set.');
    console.error('To run live sync, set the env var:');
    console.error('  LINEAR_API_KEY="lin_api_..." node scripts/ops/sync-github-to-linear.mjs\n');
    console.error('Or test in dry-run mode:');
    console.error('  node scripts/ops/sync-github-to-linear.mjs --dry-run\n');
    process.exit(1);
  }

  runSync({ apiKey, isDryRun }).catch((err) => {
    console.error('\n[sync-github-to-linear] Fatal error:', err.message);
    process.exit(1);
  });
}
