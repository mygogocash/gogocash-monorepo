/** Preview bootstrap policy. No credentials, child processes, network or SQL.
 * createPlan reads only the fixed source set below. Source SHA and future ledger
 * entries are reported/checked separately so approval never hashes itself.
 */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { archiveStampFromKey } from './lib/archive-age.mjs';

export const TARGET = Object.freeze({ logicalDatabase:'gogocash-preview', branch:'main', physicalDatabase:'postgres', host:'aws-ap-southeast-1-2.pg.psdb.cloud', port:5432, branchSuffix:'k660wozwfvzq' });
export const TARGET_FINGERPRINT = '9449821c14a17f7a';
export const MONGO_DATABASE = 'test';
export const PRINCIPAL_ROLES = Object.freeze({owner:'PENDING',loader:'etl_loader',verifier:'verify_ro'});
export const CREDENTIAL_ENV = Object.freeze({owner:'PREVIEW_BOOTSTRAP_OWNER_PASSWORD',loader:'PREVIEW_BOOTSTRAP_LOADER_PASSWORD',verifier:'PREVIEW_BOOTSTRAP_VERIFIER_PASSWORD'});
export const SQL_FILES = Object.freeze({open:'packages/db/roles/etl-load-open.sql',defaults:'packages/db/roles/etl-load-defaults.sql',close:'packages/db/roles/etl-load-close.sql',roles:'packages/db/roles/roles.sql',handoff:'packages/db/roles/admin-definer-owner.sql'});
export const FILES = Object.freeze([
  'scripts/migration/preview-bootstrap-policy.mjs','scripts/migration/preview-bootstrap-runtime.mjs','scripts/migration/preview-bootstrap-io.mjs','scripts/migration/preview-bootstrap.mjs','scripts/migration/preview-bootstrap.Dockerfile',
  '.depot/workflows/preview-bootstrap.yml','scripts/check-migration-ledger.mjs','scripts/check-hidden-code.mjs','scripts/check-commit-provenance.mjs','scripts/release-readiness.mjs','scripts/migration/install-closure.mjs',
  ...Object.values(SQL_FILES),'package.json','package-lock.json','.npmrc','apps/migration-loader/package.json','apps/migration-loader/Dockerfile','apps/api/scripts/money-field-inventory.ts','packages/data-model/package.json','packages/db/package.json','packages/money/package.json','docs/migration/disposition-register.json',
]);
export const SOURCE_ROOTS = Object.freeze(['apps/migration-loader/docker','apps/migration-loader/bin','apps/migration-loader/src','packages/data-model/bin','packages/data-model/src','packages/db/src','packages/db/roles','packages/db/ddl','packages/db/contracts','packages/money/src','scripts/migration/lib']);
export const REQUIRED_LEDGER_STEPS = Object.freeze(['w-1-synthetic-only-preview-waiver','w-3-agent-preview-database-credential','d4-seed-archive','preview-bootstrap-authorization']);
export const isAuthorityLedgerStep = stepId => typeof stepId==='string' && (REQUIRED_LEDGER_STEPS.includes(stepId) || /^w-[13](?:-|$)/.test(stepId));
export class BootstrapPolicyError extends Error { constructor(code) { super(code); this.name='Error'; this.code=code; } }
const stop = code => { throw new BootstrapPolicyError(code); };
const HASH=/^[0-9a-f]{64}$/, SHA=/^[0-9a-f]{40}$/, SQL_NAME=/^[a-z_][a-z0-9_]{0,62}$/;
const PENDING='PENDING', METADATA_ROLE='pscale_api_ndgheepqqv97';
const plans=new WeakSet();
const matches = (value, pattern) => typeof value==='string' && pattern.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value));
function exact(value, required, optional=[], code='BOOTSTRAP_MANIFEST_REFUSED') {
  if (!plain(value) || Object.getOwnPropertySymbols(value).length) stop(code);
  const keys=Object.keys(value);
  if (keys.length>required.length+optional.length || required.some(key=>!Object.hasOwn(value,key)) || keys.some(key=>![...required,...optional].includes(key)) || Object.values(Object.getOwnPropertyDescriptors(value)).some(d=>!Object.hasOwn(d,'value'))) stop(code);
}
const freeze = value => { if(value && typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value; };
const canonical = value => Array.isArray(value) ? '['+value.map(canonical).join(',')+']' : plain(value) ? '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}' : JSON.stringify(value);
const text = (value,max=256) => typeof value==='string' && value.length>0 && value.length<=max && !/[\u0000-\u001f\u007f]/.test(value);

export function validateDispatch(input, context) {
  const code='BOOTSTRAP_DISPATCH_REFUSED';
  exact(input,['sourceSha'],['operation','confirmPlanDigest'],code);exact(context,['ref','actor'],[],code);
  const operation=input.operation??'plan', confirmPlanDigest=input.confirmPlanDigest??null;
  if (!['plan','apply'].includes(operation) || !matches(input.sourceSha,SHA) || !text(context.ref) || !text(context.actor,39)) stop(code);
  if ((confirmPlanDigest!==null && !matches(confirmPlanDigest,HASH)) || (operation==='apply' && (context.ref!=='refs/heads/main' || context.actor!=='KunanonJ' || !matches(confirmPlanDigest,HASH)))) stop(code);
  return freeze({operation,sourceSha:input.sourceSha,confirmPlanDigest,actor:context.actor});
}

function validateManifest(input) {
  exact(input,['schema','target','principals','archive','register','load','recovery']);
  if(input.schema!=='gogocash-preview-bootstrap/v1')stop('BOOTSTRAP_MANIFEST_REFUSED');
  exact(input.target,Object.keys(TARGET));
  if(Object.entries(TARGET).some(([key,value])=>input.target[key]!==value))stop('BOOTSTRAP_MANIFEST_REFUSED');
  exact(input.principals,['owner','loader','verifier']);
  const blockers=[];
  for(const phase of ['owner','loader','verifier']){
    const p=input.principals[phase];exact(p,['connectionUsername','sessionUser','executionRole']);
    const values=Object.values(p);
    if(values.some(value=>value===METADATA_ROLE || (typeof value==='string'&&value.startsWith(METADATA_ROLE+'.'))))stop('BOOTSTRAP_MANIFEST_REFUSED');
    if(values.some(value=>value===PENDING)){
      if(values.some(value=>value!==PENDING && (typeof value!=='string'||value.length>100)) || (phase!=='owner'&&p.executionRole!==PRINCIPAL_ROLES[phase]))stop('BOOTSTRAP_MANIFEST_REFUSED');
      // Partial mappings carry no executable authority; remaining values still
      // must conform to their eventual field syntax.
      if(p.sessionUser!==PENDING&&!matches(p.sessionUser,SQL_NAME))stop('BOOTSTRAP_MANIFEST_REFUSED');
      if(p.executionRole!==PENDING&&!matches(p.executionRole,SQL_NAME))stop('BOOTSTRAP_MANIFEST_REFUSED');
      if(p.connectionUsername!==PENDING&&(typeof p.connectionUsername!=='string'||!/^[a-z_][a-z0-9_]{0,62}\.k660wozwfvzq$/.test(p.connectionUsername)))stop('BOOTSTRAP_MANIFEST_REFUSED');
      blockers.push(`${phase.toUpperCase()}_PRINCIPAL_PENDING`);continue;
    }
    if(!matches(p.sessionUser,SQL_NAME) || /prod/i.test(p.sessionUser) || p.executionRole!==p.sessionUser || p.connectionUsername!==`${p.sessionUser}.${TARGET.branchSuffix}` || (phase!=='owner'&&p.executionRole!==PRINCIPAL_ROLES[phase]) || (phase==='owner'&&['etl_loader','verify_ro'].includes(p.executionRole)))stop('BOOTSTRAP_MANIFEST_REFUSED');
  }
  exact(input.archive,['key','sha256','metaSha256','provenanceStepId','dataClass','storage']);
  if(input.archive.dataClass!=='synthetic')stop('BOOTSTRAP_MANIFEST_REFUSED');
  exact(input.archive.storage,['accountId','bucket']);
  for(const key of ['accountId','bucket']){
    const value=input.archive.storage[key];
    if(value===PENDING){blockers.push(`ARCHIVE_STORAGE_${key==='accountId'?'ACCOUNT':'BUCKET'}_PENDING`);continue;}
    if(key==='accountId' ? (!text(value,32)||!/^[0-9a-f]{32}$/.test(value)) : (!text(value,63)||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)||!value.split('-').includes('preview')||/prod/i.test(value)))stop('BOOTSTRAP_MANIFEST_REFUSED');
  }
  if(input.archive.key===PENDING)blockers.push('ARCHIVE_KEY_PENDING');
  else{
    if(typeof input.archive.key!=='string'||!/^mongo\/gogocash-preview-\d{4}-\d{2}-\d{2}T\d{6}Z\.archive\.gz$/.test(input.archive.key))stop('BOOTSTRAP_MANIFEST_REFUSED');
    try{archiveStampFromKey(input.archive.key);}catch{stop('BOOTSTRAP_MANIFEST_REFUSED');}
  }
  for(const key of ['sha256','metaSha256'])if(input.archive[key]===PENDING)blockers.push(key==='sha256'?'ARCHIVE_HASH_PENDING':'ARCHIVE_META_HASH_PENDING');else if(!matches(input.archive[key],HASH))stop('BOOTSTRAP_MANIFEST_REFUSED');
  if(input.archive.provenanceStepId===PENDING)blockers.push('ARCHIVE_PROVENANCE_PENDING');else if(input.archive.provenanceStepId!=='d4-seed-archive')stop('BOOTSTRAP_MANIFEST_REFUSED');
  exact(input.register,['path','sha256','status']);
  if(input.register.path!=='docs/migration/disposition-register.json'||input.register.status!=='any')stop('BOOTSTRAP_MANIFEST_REFUSED');
  if(input.register.sha256===PENDING)blockers.push('REGISTER_HASH_PENDING');else if(!matches(input.register.sha256,HASH))stop('BOOTSTRAP_MANIFEST_REFUSED');
  exact(input.load,['scope','oplogMode']);
  if(input.load.scope!=='all'||!['oplog-bounds','empty-oplog-fallback',PENDING].includes(input.load.oplogMode))stop('BOOTSTRAP_MANIFEST_REFUSED');
  if(input.load.oplogMode===PENDING)blockers.push('OPLOG_MODE_PENDING');
  exact(input.recovery,['procedure','acknowledged']);
  if(input.recovery.procedure!=='stop-close-regrant-review'||typeof input.recovery.acknowledged!=='boolean')stop('BOOTSTRAP_MANIFEST_REFUSED');
  if(!input.recovery.acknowledged)blockers.push('RECOVERY_UNACKNOWLEDGED');
  return {manifest:structuredClone(input),blockers};
}

function sourceFiles(repoRoot){
  const paths=new Set(FILES),maxFile=8*1024*1024,maxTotal=32*1024*1024;
  if(typeof repoRoot!=='string'||!isAbsolute(repoRoot))stop('BOOTSTRAP_SOURCE_REFUSED');
  let total=0;
  function walk(path){
    for(const entry of readdirSync(join(repoRoot,path),{withFileTypes:true})){
      const child=`${path}/${entry.name}`;
      if(entry.isSymbolicLink())stop('BOOTSTRAP_SOURCE_REFUSED');
      if(entry.isDirectory())walk(child);
      else if(entry.isFile()&&/\.(?:ts|mjs|cjs|json|sql|sh)$/.test(entry.name))paths.add(child);
      else if(!entry.isFile())stop('BOOTSTRAP_SOURCE_REFUSED');
      if(paths.size>2048)stop('BOOTSTRAP_SOURCE_REFUSED');
    }
  }
  try{
    for(const path of SOURCE_ROOTS){
      for(let p=path;p;p=p.includes('/')?p.slice(0,p.lastIndexOf('/')):'')if(lstatSync(join(repoRoot,p)).isSymbolicLink())stop('BOOTSTRAP_SOURCE_REFUSED');
      walk(path);
    }
    return [...paths].sort().map(path=>{
      for(let p=path;p;p=p.includes('/')?p.slice(0,p.lastIndexOf('/')):'')if(lstatSync(join(repoRoot,p)).isSymbolicLink())stop('BOOTSTRAP_SOURCE_REFUSED');
      const fd=openSync(join(repoRoot,path),constants.O_RDONLY|constants.O_NOFOLLOW);
      try{
        const stat=fstatSync(fd);if(!stat.isFile()||stat.size>maxFile||(total+=stat.size)>maxTotal)stop('BOOTSTRAP_SOURCE_REFUSED');
        const bytes=readFileSync(fd);if(bytes.length!==stat.size)stop('BOOTSTRAP_SOURCE_REFUSED');
        return {path,sha256:hash(bytes)};
      }finally{closeSync(fd);}
    });
  }catch{stop('BOOTSTRAP_SOURCE_REFUSED');}
}

export function createPlan(input,options){
  exact(options,['repoRoot','sourceSha'],[],'BOOTSTRAP_SOURCE_REFUSED');
  if(!matches(options.sourceSha,SHA))stop('BOOTSTRAP_SOURCE_REFUSED');
  const {manifest,blockers}=validateManifest(input),files=sourceFiles(options.repoRoot);
  const actualRegister=files.find(file=>file.path===manifest.register.path).sha256;
  if(manifest.register.sha256!==PENDING&&manifest.register.sha256!==actualRegister)stop('BOOTSTRAP_REGISTER_DRIFT');
  const planDigest=hash(canonical({schema:'gogocash-preview-bootstrap-plan/v1',manifest,files}));
  const load={...manifest.load,deferUniques:manifest.load.oplogMode==='empty-oplog-fallback',deferredUniquesRequired:manifest.load.oplogMode==='empty-oplog-fallback'};
  const plan=freeze({...manifest,schema:'gogocash-preview-bootstrap-plan/v1',sourceSha:options.sourceSha,planDigest,manifest,load,files,applyBlockers:blockers,applyReady:blockers.length===0});
  plans.add(plan);return plan;
}

export function assertApplyAuthority(plan,options){
  const code='BOOTSTRAP_AUTHORITY_REFUSED';
  if(!plans.has(plan))stop(code);
  if(!plan.applyReady)stop('BOOTSTRAP_PLAN_INCOMPLETE');
  exact(options,['ledgerEntries','actor','confirmPlanDigest'],[],code);
  if(options.actor!=='KunanonJ'||options.confirmPlanDigest!==plan.planDigest||!Array.isArray(options.ledgerEntries)||options.ledgerEntries.length>256)stop(code);
  const required=new Map();
  for(const entry of options.ledgerEntries){
    exact(entry,['fields','mergedBy','mergeCommit'],[],code);
    const fields=entry.fields;
    if(!plain(fields)||typeof fields.step_id!=='string')stop(code);
    if(!isAuthorityLedgerStep(fields.step_id))continue;
    if(required.has(fields.step_id))stop(code);
    const common=['step_id','environment','plan_digest','operator','approver','approval_quote','approved_at','pre_counts','post_counts','run_id','result'];
    exact(fields,common,['data_class','applies_to','revoked_if','archive_key','archive_sha256','archive_meta_sha256','target_fingerprint','applied_at','source_database','archive_producer','dump_scope','real_data_detected'],code);
    if(Object.values(fields).some(value=>!text(value,1024))||entry.mergedBy!=='KunanonJ'||!matches(entry.mergeCommit,SHA)||fields.environment!=='preview'||fields.result!=='PASS'||!/^founder(?: \(KunanonJ\))?$/.test(fields.approver)||/PENDING/i.test(fields.approval_quote)||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(fields.approved_at)||!Number.isFinite(Date.parse(fields.approved_at)))stop(code);
    // A later family entry can withdraw a waiver without repeating its exact ID.
    // No PASS silently overrides failure/real-data evidence; reconciliation
    // must be explicit before the current ledger can authorize another run.
    if(/^w-[13](?:-|$)/.test(fields.step_id) && (fields.data_class!=='synthetic'||fields.applies_to!=='preview'||(Object.hasOwn(fields,'real_data_detected')&&fields.real_data_detected!=='false')))stop(code);
    if(REQUIRED_LEDGER_STEPS.includes(fields.step_id))required.set(fields.step_id,fields);
  }
  if(REQUIRED_LEDGER_STEPS.some(step=>!required.has(step)))stop(code);
  for(const step of ['w-1-synthetic-only-preview-waiver','w-3-agent-preview-database-credential']){
    const entry=required.get(step);if(entry.data_class!=='synthetic'||entry.applies_to!=='preview'||(step.startsWith('w-1')&&entry.revoked_if!=='real-data-detected'))stop(code);
  }
  for(const step of ['d4-seed-archive','preview-bootstrap-authorization']){
    const entry=required.get(step);
    if(entry.data_class!=='synthetic'||entry.applies_to!=='preview'||entry.archive_key!==plan.archive.key||entry.archive_sha256!==plan.archive.sha256||entry.archive_meta_sha256!==plan.archive.metaSha256)stop(code);
  }
  const archiveEvidence=required.get('d4-seed-archive');
  if(archiveEvidence.source_database!==MONGO_DATABASE||archiveEvidence.archive_producer!=='mongo-r2-backup'||archiveEvidence.dump_scope!=='full-cluster-oplog')stop(code);
  const authorization=required.get('preview-bootstrap-authorization');
  if(authorization.plan_digest!==plan.planDigest||authorization.target_fingerprint!==TARGET_FINGERPRINT)stop(code);
  return freeze({authorized:true,actor:options.actor,planDigest:plan.planDigest});
}
