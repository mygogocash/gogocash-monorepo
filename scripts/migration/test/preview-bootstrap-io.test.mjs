import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseCli, validateMetadata, credentialPasswords, verifyReport, ledgerEnvelope, captured, createRuntimeIo, downloadArchive } from '../preview-bootstrap-io.mjs';
import { archiveBytes, gzip, stream } from '../../../packages/data-model/test/fixtures/archive-writer.ts';
import { archiveMeta } from '../../../packages/data-model/bin/archive-meta.ts';

test('CLI defaults to an inert plan and rejects executable path/flag injection', () => {
  assert.equal(parseCli([]).operation, 'plan');
  for (const argv of [['--operation','shell'], ['--manifest','../../secret'], ['--source-sha','a'.repeat(40)+'\n'], ['--operation','apply','--operation','plan']]) {
    assert.throws(() => parseCli(argv), /BOOTSTRAP_INPUT_REFUSED/);
  }
});
test('a timed out child cannot report success even if its TERM handler exits zero',async()=>{
  await assert.rejects(captured(process.execPath,['-e','process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},100)'],{env:{PATH:process.env.PATH},timeout:100,killGrace:30}),/BOOTSTRAP_CHILD_FAILED/);
});
test('a child ignoring TERM is killed and awaited without leaking raw errors',async()=>{
  const start=Date.now();
  await assert.rejects(captured(process.execPath,['-e','process.stderr.write("fixture-sensitive-value");process.on("SIGTERM",()=>{});setInterval(()=>{},100)'],{env:{PATH:process.env.PATH},timeout:100,killGrace:30}),error=>error.message==='BOOTSTRAP_CHILD_FAILED');
  assert.ok(Date.now()-start<5000);
});
const meta = () => ({ schema:'archive-meta/v1',sha256:'a'.repeat(64),namespaces:[{db:'test',collection:'users',docs:3,eof:true},{db:'',collection:'oplog',docs:0,eof:true}],oplog:{entries:0,first_ts:null,last_ts:null} });
test('archive metadata refuses production namespaces and mismatched/partial snapshots', () => {
  const plan={archive:{sha256:'a'.repeat(64)},load:{oplogMode:'empty-oplog-fallback'}};
  assert.equal(validateMetadata(meta(),plan),true);
  assert.equal(validateMetadata({...meta(),namespaces:[...meta().namespaces,{db:'admin',collection:'system.version',docs:1,eof:true},{db:'config',collection:'system.sessions',docs:0,eof:true},{db:'local',collection:'startup_log',docs:1,eof:true}]},plan),true);
  for (const mutate of [m=>{m.namespaces[0].db='production';},m=>{m.sha256='b'.repeat(64);},m=>{m.namespaces[0].eof=false;},m=>{m.oplog.first_ts={t:1,i:0};},m=>{m.namespaces.pop();}]) {
    const m=meta(); mutate(m); assert.throws(()=>validateMetadata(m,plan),/BOOTSTRAP_ARCHIVE_REFUSED/);
  }
});
test('only complete canonical gating verification can pass; media is non-gating', () => {
  const report={result:'PASS',checks:['I1','I2','I3','I6','I7','orphans','anomalies','frozen-counts'].map(id=>({id,result:'PASS'}))};
  assert.equal(verifyReport(report),true);
  assert.equal(verifyReport({...report,checks:[...report.checks,{id:'media',result:'FAIL',gating:false}]}),true);
  for (const checks of [report.checks.slice(1),[...report.checks,report.checks[0]],report.checks.map(c=>c.id==='I6'?{...c,result:'SKIPPED',gating:false}:c)]) {
    assert.throws(()=>verifyReport({...report,checks}),/BOOTSTRAP_VERIFY_REFUSED/);
  }
});
test('credential boundary rejects ambient connection overrides before reading named passwords', () => {
  const env={PREVIEW_BOOTSTRAP_OWNER_PASSWORD:'opaque-owner',PREVIEW_BOOTSTRAP_LOADER_PASSWORD:'opaque-loader',PREVIEW_BOOTSTRAP_VERIFIER_PASSWORD:'opaque-verifier'};
  assert.deepEqual(Object.keys(credentialPasswords(env)),['owner','loader','verifier']);
  for (const field of ['PGHOST','PGHOSTADDR','PGOPTIONS','PGSERVICE','DATABASE_URL','NODE_OPTIONS']) {
    assert.throws(()=>credentialPasswords({...env,[field]:'injected'}),/BOOTSTRAP_ENV_REFUSED/);
  }
  assert.throws(()=>credentialPasswords({...env,PREVIEW_BOOTSTRAP_LOADER_PASSWORD:env.PREVIEW_BOOTSTRAP_OWNER_PASSWORD}),/BOOTSTRAP_CREDENTIAL_REFUSED/);
});
test('ledger authority needs a founder merged main PR for the last change to the exact entry', () => {
  const sha='a'.repeat(40),path='docs/migration/ledger/entries/2026-10-15-preview-bootstrap-authorization.md';
  const pr={merged:true,merged_by:{login:'KunanonJ'},merge_commit_sha:sha,base:{ref:'main',repo:{full_name:'mygogocash/gogocash-monorepo'}}};
  assert.equal(ledgerEnvelope({fields:{result:'PASS'},path,commit:sha,pr,files:[{filename:path,status:'added'}]}).mergedBy,'KunanonJ');
  for (const change of [{merged:false},{merged_by:{login:'other'}},{merge_commit_sha:'b'.repeat(40)},{base:{ref:'preview'}}]) {
    assert.throws(()=>ledgerEnvelope({fields:{},path,commit:sha,pr:{...pr,...change},files:[{filename:path,status:'modified'}]}),/BOOTSTRAP_LEDGER_REFUSED/);
  }
  assert.throws(()=>ledgerEnvelope({fields:{},path,commit:sha,pr,files:[]}),/BOOTSTRAP_LEDGER_REFUSED/);
});

test('real canonical archive metadata is recomputed without misreading a backup optime sidecar or DB credentials',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bootstrap-adapter-'));
  const bytes=gzip(archiveBytes({namespaces:[{db:'test',collection:'users'}],blocks:[{db:'test',collection:'users',eof:true},{db:'',collection:'oplog',eof:true}]}));
  const metadata=await archiveMeta(stream(bytes));
  const plan={archive:{sha256:createHash('sha256').update(bytes).digest('hex'),metaSha256:createHash('sha256').update(JSON.stringify(metadata)+'\n').digest('hex'),key:'mongo/gogocash-preview-2026-10-15T000000Z.archive.gz'},register:{path:'docs/migration/disposition-register.json'},load:{oplogMode:'empty-oplog-fallback',deferUniques:true}};
  writeFileSync(join(dir,'archive.gz'),bytes,{mode:0o600});
  const calls=[];
  const env=new Proxy({PREVIEW_BOOTSTRAP_HMAC_KEY:'a'.repeat(64)},{get(target,key){if(String(key).endsWith('_PASSWORD'))throw new Error('DB credential read before inputs validated');return target[key];}});
  const io=createRuntimeIo({repoRoot:new URL('../../../',import.meta.url).pathname,inputDir:dir,workDir:join(dir,'work'),env,run:async(command,args)=>{calls.push({command,args});return '';}});
  try {
    const prepared=await io.prepareInputs(plan);
    assert.equal(prepared.validated,true);assert.equal(existsSync(join(dir,'archive-meta.json')),false);
    assert.ok(calls[0].args.includes('--check-args'));assert.equal(calls[1].command,'mongod');
    assert.ok(!JSON.stringify(calls).includes(env.PREVIEW_BOOTSTRAP_HMAC_KEY));
    await io.dispose();assert.equal(existsSync(join(dir,'work')),false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('R2 fetch pins storage and archive bytes and never fetches the producer optime sidecar',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'bootstrap-fetch-')),bytes=Buffer.from('fixture-archive');
  const env={PREVIEW_BOOTSTRAP_R2_ACCOUNT_ID:'a'.repeat(32),PREVIEW_BOOTSTRAP_R2_BUCKET:'gogocash-preview-backup',PREVIEW_BOOTSTRAP_R2_ACCESS_KEY_ID:'fixture-key',PREVIEW_BOOTSTRAP_R2_SECRET_ACCESS_KEY:'fixture-secret'};
  const plan={applyReady:true,archive:{storage:{accountId:env.PREVIEW_BOOTSTRAP_R2_ACCOUNT_ID,bucket:env.PREVIEW_BOOTSTRAP_R2_BUCKET},key:'mongo/gogocash-preview-2026-10-15T000000Z.archive.gz',sha256:createHash('sha256').update(bytes).digest('hex')}};
  const calls=[];
  try {
    await downloadArchive({plan,directory:join(dir,'inputs'),env,run:async(command,args)=>{calls.push({command,args});writeFileSync(args[3],bytes,{mode:0o600});return '';}});
    assert.equal(calls.length,1);assert.equal(calls[0].command,'aws');assert.ok(!JSON.stringify(calls).includes('fixture-secret'));
    await assert.rejects(downloadArchive({plan,directory:join(dir,'other'),env:{...env,PREVIEW_BOOTSTRAP_R2_BUCKET:'production'},run:()=>{throw new Error('must not fetch');}}),/BOOTSTRAP_STORAGE_REFUSED/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
