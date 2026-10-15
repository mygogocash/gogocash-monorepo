#!/usr/bin/env node
// Native Depot entry point. Plan is entirely local; apply stages require a
// founder-merged authority envelope created by the secret-free verify job.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlan, validateDispatch, assertApplyAuthority } from './preview-bootstrap-policy.mjs';
import { parseCli, collectLedgerAuthority, downloadArchive, createRuntimeIo } from './preview-bootstrap-io.mjs';
import { runPreviewBootstrap } from './preview-bootstrap-runtime.mjs';
import { archiveStampFromKey, assertArchiveNewerThanLastApply } from './lib/archive-age.mjs';
import { frontMatterFields } from '../check-migration-ledger.mjs';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const refused=code=>{throw new Error(code);};
function archiveAge(plan) {
  const entriesDir=join(ROOT,'docs/migration/ledger/entries'),archiveTime=archiveStampFromKey(plan.archive.key);
  assertArchiveNewerThanLastApply({archiveTime,entriesDir});
  let images=false;
  for(const name of readdirSync(entriesDir).filter(n=>n.endsWith('.md'))) {
    const f=frontMatterFields(readFileSync(join(entriesDir,name),'utf8'));
    if(f.step_id!=='images-on'||f.environment!=='preview')continue;
    const applied=Date.parse(f.applied_at);
    if(!Number.isFinite(applied)||archiveTime<=applied||f.environment!=='preview'||f.result!=='PASS'||f.database!=='test')refused('BOOTSTRAP_ARCHIVE_AGE_REFUSED');
    images=true;
  }
  if(!images)refused('BOOTSTRAP_ARCHIVE_AGE_REFUSED');
}
function authorityFile(operation) {
  if(operation==='execute')return '/inputs/authority.json';
  const temp=process.env.RUNNER_TEMP;
  if(typeof temp!=='string'||!temp.startsWith('/')||temp==='/'||temp.includes('\n'))refused('BOOTSTRAP_RUNNER_REFUSED');
  return join(temp,'preview-bootstrap-inputs','authority.json');
}
export async function main(argv=process.argv.slice(2)) {
  process.umask(0o077);
  try {
    const options=parseCli(argv);
    if(!options.sourceSha)refused('BOOTSTRAP_SOURCE_SHA_REQUIRED');
    const plan=createPlan(JSON.parse(readFileSync(join(ROOT,options.manifest),'utf8')),{repoRoot:ROOT,sourceSha:options.sourceSha});
    if(options.operation==='plan') {
      console.log(JSON.stringify({status:'PLAN',sourceSha:plan.sourceSha,planDigest:plan.planDigest,target:plan.target,applyReady:plan.applyReady,applyBlockers:plan.applyBlockers}));return 0;
    }
    const dispatch=validateDispatch({operation:'apply',sourceSha:options.sourceSha,confirmPlanDigest:options.confirmPlanDigest},{ref:process.env.GITHUB_REF,actor:process.env.GITHUB_ACTOR});
    if(!plan.applyReady)refused('BOOTSTRAP_PLAN_INCOMPLETE');
    if(options.operation==='authorize') {
      const ledgerEntries=await collectLedgerAuthority({repoRoot:ROOT,sourceSha:plan.sourceSha,token:process.env.GH_TOKEN});
      assertApplyAuthority(plan,{ledgerEntries,actor:dispatch.actor,confirmPlanDigest:dispatch.confirmPlanDigest});archiveAge(plan);
      const file=authorityFile(options.operation);mkdirSync(dirname(file),{mode:0o700});
      writeFileSync(file,JSON.stringify({sourceSha:plan.sourceSha,planDigest:plan.planDigest,actor:dispatch.actor,ledgerEntries}),{mode:0o600,flag:'wx'});
      console.log(JSON.stringify({status:'AUTHORIZED',planDigest:plan.planDigest}));return 0;
    }
    const authority=JSON.parse(readFileSync(authorityFile(options.operation),'utf8'));
    if(authority.sourceSha!==plan.sourceSha||authority.planDigest!==plan.planDigest||authority.actor!==dispatch.actor)refused('BOOTSTRAP_AUTHORITY_REFUSED');
    assertApplyAuthority(plan,{ledgerEntries:authority.ledgerEntries,actor:dispatch.actor,confirmPlanDigest:dispatch.confirmPlanDigest});archiveAge(plan);
    if(options.operation==='fetch') {
      await downloadArchive({plan,directory:dirname(authorityFile(options.operation))});console.log('{"status":"FETCH_VERIFIED"}');return 0;
    }
    if(process.env.BOOTSTRAP_CONTAINER!=='1')refused('BOOTSTRAP_CONTAINER_REQUIRED');
    const io=createRuntimeIo({repoRoot:ROOT});
    let result;
    try{result=await runPreviewBootstrap({plan,apply:true,io,repoRoot:ROOT});}
    finally{try{await io.dispose();}catch{if(result){result.status='FAIL';result.cleanupFailures.push({phase:'local-disposal',code:'OPERATION_FAILED'});}else refused('BOOTSTRAP_DISPOSAL_FAILED');}}
    console.log(JSON.stringify(result));
    return ['PASS','FOLLOW_UP_REQUIRED'].includes(result.status)?0:1;
  } catch(error) {
    const message=typeof error?.message==='string'&&/^BOOTSTRAP_[A-Z_]+$/.test(error.message)?error.message:'BOOTSTRAP_REFUSED';
    console.error(JSON.stringify({status:'BLOCKED',code:message}));return 1;
  }
}
if(import.meta.main)process.exitCode=await main();
