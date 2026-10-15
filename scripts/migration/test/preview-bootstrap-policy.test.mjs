import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDispatch } from '../preview-bootstrap-policy.mjs';

test('apply from a feature ref is refused before any execution authority', () => {
  assert.throws(() => validateDispatch({operation:'apply',sourceSha:'a'.repeat(40),confirmPlanDigest:'b'.repeat(16)}, {ref:'refs/heads/feature',actor:'KunanonJ'}), /BOOTSTRAP_DISPATCH_REFUSED/);
});

import { createPlan, assertApplyAuthority } from '../preview-bootstrap-policy.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
const sha = text => createHash('sha256').update(text).digest('hex');
const sourceSha='a'.repeat(40);
const context={ref:'refs/heads/main',actor:'KunanonJ'};
const target={logicalDatabase:'gogocash-preview',branch:'main',physicalDatabase:'postgres',host:'aws-ap-southeast-1-2.pg.psdb.cloud',port:5432,branchSuffix:'k660wozwfvzq'};
const principal = role => ({connectionUsername:`${role}.k660wozwfvzq`,sessionUser:role,executionRole:role});
const manifest=()=>({schema:'gogocash-preview-bootstrap/v1',target:{...target},principals:{owner:principal('postgres'),loader:principal('etl_loader'),verifier:principal('verify_ro')},archive:{key:'mongo/gogocash-preview-2026-10-15T120000Z.archive.gz',sha256:'b'.repeat(64),metaSha256:'c'.repeat(64),provenanceStepId:'d4-seed-archive',dataClass:'synthetic',storage:{accountId:'a'.repeat(32),bucket:'gogocash-preview-bootstrap'}},register:{path:'docs/migration/disposition-register.json',sha256:sha('{}\n'),status:'any'},load:{scope:'all',oplogMode:'oplog-bounds'},recovery:{procedure:'stop-close-regrant-review',acknowledged:true}});
const mandatoryFiles=['scripts/migration/preview-bootstrap-policy.mjs','scripts/migration/preview-bootstrap-runtime.mjs','scripts/migration/preview-bootstrap-io.mjs','scripts/migration/preview-bootstrap.mjs','scripts/migration/preview-bootstrap.Dockerfile','.depot/workflows/preview-bootstrap.yml','scripts/check-migration-ledger.mjs','scripts/check-hidden-code.mjs','scripts/check-commit-provenance.mjs','scripts/release-readiness.mjs','scripts/migration/install-closure.mjs','packages/db/roles/etl-load-open.sql','packages/db/roles/etl-load-defaults.sql','packages/db/roles/etl-load-close.sql','packages/db/roles/roles.sql','packages/db/roles/admin-definer-owner.sql','package.json','package-lock.json','.npmrc','apps/migration-loader/package.json','apps/migration-loader/Dockerfile','apps/api/scripts/money-field-inventory.ts','packages/data-model/package.json','packages/db/package.json','packages/money/package.json','docs/migration/disposition-register.json'];
const roots=['apps/migration-loader/docker','apps/migration-loader/bin','apps/migration-loader/src','packages/data-model/bin','packages/data-model/src','packages/db/src','packages/db/roles','packages/db/ddl','packages/db/contracts','packages/money/src','scripts/migration/lib'];
function fixture(t) {
  const repoRoot=mkdtempSync(join(tmpdir(),'bootstrap-policy-'));
  t.after(()=>rmSync(repoRoot,{recursive:true,force:true}));
  for(const path of roots)mkdirSync(join(repoRoot,path),{recursive:true});
  for(const path of mandatoryFiles){mkdirSync(dirname(join(repoRoot,path)),{recursive:true});writeFileSync(join(repoRoot,path),path.endsWith('disposition-register.json')?'{}\n':'fixture source\n');}
  writeFileSync(join(repoRoot,'apps/migration-loader/src/load.ts'),'fixed loader body\n');
  return {repoRoot,sourceSha};
}
function ledger(plan) {
  const fields=step_id=>({step_id,environment:'preview',plan_digest:'none',operator:'founder',approver:'founder',approval_quote:'Approve synthetic fixture only',approved_at:'2026-10-15T12:00:00Z',pre_counts:'none',post_counts:'none',run_id:'fixture',result:'PASS'});
  const archive={archive_key:plan.archive.key,archive_sha256:plan.archive.sha256,archive_meta_sha256:plan.archive.metaSha256,data_class:'synthetic',applies_to:'preview'};
  return [
    {fields:{...fields('w-1-synthetic-only-preview-waiver'),data_class:'synthetic',applies_to:'preview',revoked_if:'real-data-detected'}},
    {fields:{...fields('w-3-agent-preview-database-credential'),data_class:'synthetic',applies_to:'preview'}},
    {fields:{...fields('d4-seed-archive'),...archive,source_database:'test',archive_producer:'mongo-r2-backup',dump_scope:'full-cluster-oplog'}},
    {fields:{...fields('preview-bootstrap-authorization'),...archive,plan_digest:plan.planDigest,target_fingerprint:'9449821c14a17f7a'}}
  ].map(e=>({...e,mergedBy:'KunanonJ',mergeCommit:'d'.repeat(40)}));
}

test('dispatch defaults to inert plan and refuses injection, unknown operations and non-founder apply',()=>{
  assert.deepEqual(validateDispatch({sourceSha},context),{operation:'plan',sourceSha,confirmPlanDigest:null,actor:'KunanonJ'});
  for(const input of [{sourceSha:sourceSha+'\n'},{sourceSha,operation:'deploy'},{sourceSha,operation:'apply',confirmPlanDigest:'x'},{sourceSha,sql:'DO secret_payload'}])assert.throws(()=>validateDispatch(input,context),/^Error: BOOTSTRAP_DISPATCH_REFUSED$/);
  assert.throws(()=>validateDispatch({sourceSha,operation:'apply',confirmPlanDigest:'b'.repeat(64)},{...context,actor:'another-owner'}),/BOOTSTRAP_DISPATCH_REFUSED/);
});

test('pending template produces an inert plan but cannot acquire authority',t=>{
  const opts=fixture(t), m=manifest();
  m.principals.owner={connectionUsername:'PENDING',sessionUser:'PENDING',executionRole:'PENDING'};
  m.archive.sha256='PENDING'; m.archive.metaSha256='PENDING';m.archive.provenanceStepId='PENDING';m.archive.key='PENDING';
  m.register.sha256='PENDING';m.load.oplogMode='PENDING';m.recovery.acknowledged=false;
  const plan=createPlan(m,opts);
  assert.equal(plan.applyReady,false);assert.ok(plan.applyBlockers.length>=5);
  assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:[],actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_PLAN_INCOMPLETE/);
});

test('fixed target and exact mappings reject production, metadata principal and implicit SET ROLE',t=>{
  const opts=fixture(t);
  for(const change of [
    m=>m.target.physicalDatabase='gogocash-preview', m=>m.target.host='attacker.invalid',m=>m.target.port=6432,m=>m.target.branch='production',m=>m.target.branchSuffix='otherbranch',
    m=>m.principals.loader=principal('pscale_api_ndgheepqqv97'),m=>m.principals.owner=principal('pscale_api_ndgheepqqv97'),
    m=>m.principals.loader.connectionUsername='etl_loader.otherbranch',m=>m.principals.loader.executionRole='postgres',m=>m.principals.owner.executionRole='another_role',
    m=>m.principals.owner.password='DO_NOT_REFLECT_THIS',m=>m.load.sql='SELECT secret',m=>m.register.path='/tmp/untrusted.sql',m=>m.archive.dataClass='production',m=>m.archive.key='mongo/railway-2026-10-15T120000Z.archive.gz',m=>m.archive.key='mongo/gogocash-preview-2026-02-30T120000Z.archive.gz',
  ]){const m=manifest();change(m);assert.throws(()=>createPlan(m,opts),error=>error.code==='BOOTSTRAP_MANIFEST_REFUSED'&&!error.message.includes('DO_NOT_REFLECT_THIS'));}
});

test('digest binds canonical files and plan inputs without source or future ledger circularity',t=>{
  const opts=fixture(t),m=manifest(), first=createPlan(m,opts);
  assert.match(first.planDigest,/^[0-9a-f]{64}$/);assert.equal(first.applyReady,true);
  const next=createPlan({...m,target:Object.fromEntries(Object.entries(m.target).reverse())},{...opts,sourceSha:'e'.repeat(40)});
  assert.equal(first.planDigest,next.planDigest);
  mkdirSync(join(opts.repoRoot,'docs/migration/ledger/entries'),{recursive:true});writeFileSync(join(opts.repoRoot,'docs/migration/ledger/entries/future.md'),'later authority\n');
  assert.equal(createPlan(m,opts).planDigest,first.planDigest);
  writeFileSync(join(opts.repoRoot,'apps/migration-loader/src/load.ts'),'changed executable body\n');
  assert.notEqual(createPlan(m,opts).planDigest,first.planDigest);
  m.archive.sha256='f'.repeat(64);assert.notEqual(createPlan(m,opts).planDigest,next.planDigest);
  assert.ok(Object.isFrozen(first.principals.owner));assert.throws(()=>{first.archive.key='changed';},TypeError);
});

test('register hash drift and source symlinks refuse before authority',t=>{
  const opts=fixture(t),m=manifest();m.register.sha256='1'.repeat(64);
  assert.throws(()=>createPlan(m,opts),/BOOTSTRAP_REGISTER_DRIFT/);
  m.register.sha256=sha('{}\n');rmSync(join(opts.repoRoot,'apps/migration-loader/src/load.ts'));
  symlinkSync('/dev/null',join(opts.repoRoot,'apps/migration-loader/src/load.ts'));
  assert.throws(()=>createPlan(m,opts),/BOOTSTRAP_SOURCE_REFUSED/);
});

test('explicit empty-oplog mode retains deferred-uniques completion gate',t=>{
  const opts=fixture(t),m=manifest();m.load.oplogMode='empty-oplog-fallback';
  const plan=createPlan(m,opts);assert.equal(plan.load.deferUniques,true);assert.equal(plan.load.deferredUniquesRequired,true);
});

test('apply requires founder-merged PASS W1 W3 archive and matching new authorization, no signatures',t=>{
  const plan=createPlan(manifest(),fixture(t));
  const entries=ledger(plan);
  assert.deepEqual(assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),{authorized:true,actor:'KunanonJ',planDigest:plan.planDigest});
  for(const change of [
    es=>es.pop(),es=>es[1].fields.result='PENDING-FOUNDER',es=>es[0].fields.result='FAIL',es=>es[3].mergedBy='untrusted',es=>delete es[3].mergeCommit,
    es=>es[3].fields.plan_digest='0'.repeat(64),es=>es[3].fields.target_fingerprint='0'.repeat(16),es=>es[3].fields.archive_sha256='0'.repeat(64),es=>es[2].fields.archive_meta_sha256='0'.repeat(64),es=>es[2].fields.data_class='production',
    es=>es[3].fields.approval_quote='PENDING-FOUNDER',es=>es.push(structuredClone(es[3])),
  ]){const copy=structuredClone(entries);change(copy);assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:copy,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);}
  assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'another-owner',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
  assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:'f'.repeat(64)}),/BOOTSTRAP_AUTHORITY_REFUSED/);
  assert.throws(()=>assertApplyAuthority(JSON.parse(JSON.stringify(plan)),{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
});

test('real PENDING template stays non-executable and reports the plan schema',t=>{
  const template=JSON.parse(readFileSync(new URL('../../../docs/migration/preview-bootstrap/TEMPLATE.json',import.meta.url),'utf8'));
  const plan=createPlan(template,fixture(t));
  assert.equal(plan.schema,'gogocash-preview-bootstrap-plan/v1');
  assert.equal(plan.manifest.schema,'gogocash-preview-bootstrap/v1');
  assert.equal(plan.applyReady,false);
  assert.ok(plan.applyBlockers.includes('ARCHIVE_STORAGE_ACCOUNT_PENDING'));
  assert.ok(plan.applyBlockers.includes('ARCHIVE_STORAGE_BUCKET_PENDING'));
});

test('JSON coercions and invalid storage cannot turn malformed input into authority',t=>{
  const opts=fixture(t);
  for(const change of [m=>m.archive.sha256=['b'.repeat(64)],m=>m.archive.metaSha256=['c'.repeat(64)],m=>m.archive.storage.accountId=['a'.repeat(32)],m=>m.archive.storage.bucket='gogocash-production-preview',m=>m.archive.storage.bucket='gogocash-assets',m=>m.archive.storage.bucket='preview\nsecret',m=>m.principals.loader.sessionUser=['etl_loader']]){
    const m=manifest();change(m);assert.throws(()=>createPlan(m,opts),/BOOTSTRAP_MANIFEST_REFUSED/);
  }
  assert.throws(()=>validateDispatch({sourceSha:[sourceSha]},context),/BOOTSTRAP_DISPATCH_REFUSED/);
  const plan=createPlan(manifest(),opts),entries=ledger(plan);entries[3].mergeCommit=['d'.repeat(40)];
  assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
});

test('archive PASS alone cannot replace canonical producer and full-cluster custody evidence',t=>{
  const plan=createPlan(manifest(),fixture(t));
  for(const [key,bad] of [['source_database','production'],['archive_producer','local-generator'],['dump_scope','database-only']]){
    const entries=ledger(plan);delete entries[2].fields[key];
    assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
    entries[2].fields[key]=bad;
    assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
  }
});

test('real repository source set can plan the committed PENDING template without missing inputs',()=>{
  const repoRoot=new URL('../../../',import.meta.url).pathname;
  const template=JSON.parse(readFileSync(join(repoRoot,'docs/migration/preview-bootstrap/TEMPLATE.json'),'utf8'));
  const plan=createPlan(template,{repoRoot,sourceSha});
  assert.equal(plan.applyReady,false);
  assert.ok(plan.files.some(file=>file.path==='scripts/migration/preview-bootstrap-io.mjs'&&/^[0-9a-f]{64}$/.test(file.sha256)));
  assert.ok(plan.files.some(file=>file.path==='scripts/migration/preview-bootstrap.Dockerfile'&&/^[0-9a-f]{64}$/.test(file.sha256)));
});

test('loader money inventory changes invalidate previously approved plan digest',t=>{
  const opts=fixture(t),m=manifest();
  mkdirSync(join(opts.repoRoot,'apps/api/scripts'),{recursive:true});
  writeFileSync(join(opts.repoRoot,'apps/api/scripts/money-field-inventory.ts'),'first money inventory\n');
  const before=createPlan(m,opts).planDigest;
  writeFileSync(join(opts.repoRoot,'apps/api/scripts/money-field-inventory.ts'),'changed money inventory\n');
  assert.notEqual(createPlan(m,opts).planDigest,before);
});

test('a suffixed W1 or W3 revocation withdraws the original PASS authority',t=>{
  const plan=createPlan(manifest(),fixture(t));
  for(const step_id of ['w-1-synthetic-only-preview-waiver-revoked','w-3-agent-preview-database-credential-revoked']){
    const entries=ledger(plan),revocation=structuredClone(entries[step_id.startsWith('w-1')?0:1]);
    revocation.fields.step_id=step_id;revocation.fields.result='FAIL';
    entries.push(revocation);
    assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
  }
});

test('family evidence of real data blocks apply even when the entry says PASS',t=>{
  const plan=createPlan(manifest(),fixture(t));
  for(const field of [{data_class:'real'},{real_data_detected:'true'}]){
    const entries=ledger(plan),finding=structuredClone(entries[0]);
    finding.fields.step_id='w-1-preview-data-finding';Object.assign(finding.fields,field);entries.push(finding);
    assert.throws(()=>assertApplyAuthority(plan,{ledgerEntries:entries,actor:'KunanonJ',confirmPlanDigest:plan.planDigest}),/BOOTSTRAP_AUTHORITY_REFUSED/);
  }
});
