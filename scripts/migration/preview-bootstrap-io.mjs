// Boundary adapters. Provider/database output is captured and never forwarded.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, lstatSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkServerIdentity } from 'node:tls';
import { createRequire } from 'node:module';
import { frontMatterFields, verifyLedgerTree } from '../check-migration-ledger.mjs';
import { isAuthorityLedgerStep } from './preview-bootstrap-policy.mjs';

const fail = code => { throw new Error(code); };
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const REPOSITORY = 'mygogocash/gogocash-monorepo';
const loaderRequire = createRequire(new URL('../../apps/migration-loader/package.json', import.meta.url));
const MANIFESTS = ['docs/migration/preview-bootstrap/TEMPLATE.json','docs/migration/preview-bootstrap/manifest.json'];
const GATES = ['I1','I2','I3','I6','I7','orphans','anomalies','frozen-counts'];
export function parseCli(argv) {
  const options = {operation:'plan',manifest:MANIFESTS[0]};
  const seen = new Set();
  for (let i=0;i<argv.length;i+=2) {
    const key = {'--operation':'operation','--manifest':'manifest','--source-sha':'sourceSha','--confirm-plan-digest':'confirmPlanDigest'}[argv[i]];
    if (!key || seen.has(key) || typeof argv[i+1]!=='string') fail('BOOTSTRAP_INPUT_REFUSED');
    seen.add(key); options[key]=argv[i+1];
  }
  if (!['plan','authorize','fetch','execute'].includes(options.operation) || !MANIFESTS.includes(options.manifest) ||
      (options.sourceSha!==undefined && !SHA.test(options.sourceSha)) ||
      (options.confirmPlanDigest!==undefined && !DIGEST.test(options.confirmPlanDigest))) fail('BOOTSTRAP_INPUT_REFUSED');
  return options;
}
export function validateMetadata(meta,plan) {
  const refuse=()=>fail('BOOTSTRAP_ARCHIVE_REFUSED');
  if (meta?.schema!=='archive-meta/v1' || meta.sha256!==plan.archive.sha256 || !Array.isArray(meta.namespaces) || meta.namespaces.length===0) refuse();
  const seen=new Set();
  let source=false,oplog=false;
  for (const ns of meta.namespaces) {
    const key=JSON.stringify([ns.db,ns.collection]);
    if (seen.has(key) || typeof ns.collection!=='string' || !ns.collection || !Number.isSafeInteger(ns.docs) || ns.docs<0 || (ns.type!=='view' && ns.eof!==true)) refuse();
    seen.add(key);
    if (ns.db==='test') source=true;
    else if (ns.db==='' && ns.collection==='oplog') oplog=true;
    else if (['admin','config','local'].includes(ns.db)) { /* Canonical loader skips system databases. */ }
    else refuse();
  }
  if (!source || !oplog || !Number.isSafeInteger(meta.oplog?.entries) || meta.oplog.entries<0) refuse();
  const bound=v=>v && ['t','i'].every(k=>Number.isInteger(v[k]) && v[k]>=0 && v[k]<=0xffffffff);
  if (meta.oplog.entries===0) {
    if (meta.oplog.first_ts!==null || meta.oplog.last_ts!==null || plan.load.oplogMode!=='empty-oplog-fallback') refuse();
  } else {
    const a=meta.oplog.first_ts,b=meta.oplog.last_ts;
    if (!bound(a)||!bound(b)||(a.t>b.t)||(a.t===b.t && a.i>b.i)||plan.load.oplogMode!=='oplog-bounds') refuse();
  }
  return true;
}
export function credentialPasswords(env) {
  for (const key of Object.keys(env)) {
    if (/^(?:PG|DATABASE_URL$|NODE_OPTIONS$|NODE_PATH$|LD_PRELOAD$|LD_LIBRARY_PATH$)/.test(key)) fail('BOOTSTRAP_ENV_REFUSED');
  }
  const passwords=Object.fromEntries(['owner','loader','verifier'].map(role=>[role,env[`PREVIEW_BOOTSTRAP_${role.toUpperCase()}_PASSWORD`]]));
  if (Object.values(passwords).some(v=>typeof v!=='string'||v.length<1||v.includes('\0')) || new Set(Object.values(passwords)).size!==3) fail('BOOTSTRAP_CREDENTIAL_REFUSED');
  return passwords;
}
export function verifyReport(report) {
  if (report?.result!=='PASS' || !Array.isArray(report.checks) || report.checks.some(c=>!GATES.includes(c.id)&&c.id!=='media') ||
      GATES.some(id=>report.checks.filter(c=>c.id===id).length!==1 || report.checks.find(c=>c.id===id).result!=='PASS')) fail('BOOTSTRAP_VERIFY_REFUSED');
  return true;
}
export function ledgerEnvelope({fields,path,commit,pr,files}) {
  if (!SHA.test(commit) || pr?.merged!==true || pr.merged_by?.login!=='KunanonJ' || pr.merge_commit_sha!==commit ||
      pr.base?.ref!=='main' || pr.base.repo?.full_name!==REPOSITORY ||
      !files.some(f=>f.filename===path && ['added','modified'].includes(f.status))) fail('BOOTSTRAP_LEDGER_REFUSED');
  return {fields,mergedBy:'KunanonJ',mergeCommit:commit};
}
// Commands are fixed by callers. Deliberately omit child stdout/stderr from errors.
export async function captured(command,args,{cwd,env,timeout=120000,killGrace=5000,maxBytes=4*1024*1024}={}) {
  return new Promise((resolve,reject)=>{
    const grouped=process.platform!=='win32';
    const child=spawn(command,args,{cwd,env,detached:grouped,stdio:['ignore','pipe','pipe']});
    let stdout='',bytes=0,overflow=false,timedOut=false,spawnFailed=false,killTimer;
    // The canonical CLI spawns psql/mongorestore. Await and terminate the
    // whole group so cleanup never races a surviving COPY child.
    const kill=signal=>{try{if(grouped&&child.pid)process.kill(-child.pid,signal);else child.kill(signal);}catch(error){if(error.code!=='ESRCH')spawnFailed=true;}};
    const stop=()=>{kill('SIGTERM');killTimer??=setTimeout(()=>kill('SIGKILL'),killGrace);};
    const timer=setTimeout(()=>{timedOut=true;stop();},timeout);
    const consume=(chunk,save)=>{bytes+=chunk.length;if(bytes>maxBytes){overflow=true;stop();}else if(save)stdout+=chunk.toString();};
    child.stdout.on('data',c=>consume(c,true)); child.stderr.on('data',c=>consume(c,false));
    child.on('error',()=>{spawnFailed=true;});
    child.on('close',(code)=>{clearTimeout(timer);clearTimeout(killTimer);if(code!==0||overflow||timedOut||spawnFailed)reject(new Error('BOOTSTRAP_CHILD_FAILED'));else resolve(stdout);});
  });
}
const localEnv=()=>({PATH:process.env.PATH,LANG:'C.UTF-8',HOME:'/nonexistent',AWS_EC2_METADATA_DISABLED:'true',AWS_CONFIG_FILE:'/dev/null',AWS_SHARED_CREDENTIALS_FILE:'/dev/null'});
export async function collectLedgerAuthority({repoRoot,sourceSha,token,request=fetch,run=captured}) {
  const root=join(repoRoot,'docs/migration/ledger');
  const hygiene=verifyLedgerTree({root});
  if (hygiene.cannotVerify||hygiene.violations.length) fail('BOOTSTRAP_LEDGER_REFUSED');
  if (!token) fail('BOOTSTRAP_LEDGER_REFUSED');
  const api=async suffix=>{
    const r=await request(`https://api.github.com/repos/${REPOSITORY}/${suffix}`,{headers:{Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(30000)});
    if (!r.ok) fail('BOOTSTRAP_LEDGER_REFUSED'); return r.json();
  };
  const entries=[];
  for (const file of readdirSync(join(root,'entries')).filter(n=>/^[a-z0-9-]+\.md$/.test(n))) {
    const path=`docs/migration/ledger/entries/${file}`,fields=frontMatterFields(readFileSync(join(repoRoot,path),'utf8'));
    if (!isAuthorityLedgerStep(fields.step_id)) continue;
    const commit=(await run('git',['log','--first-parent','-1','--format=%H',sourceSha,'--',path],{cwd:repoRoot,env:localEnv()})).trim();
    if (!SHA.test(commit)) fail('BOOTSTRAP_LEDGER_REFUSED');
    const prs=await api(`commits/${commit}/pulls?per_page=100`);
    let envelope;
    for (const candidate of prs) {
      if (!Number.isSafeInteger(candidate.number)) continue;
      const pr=await api(`pulls/${candidate.number}`);
      if (pr.merge_commit_sha!==commit) continue;
      const files=[];
      for(let page=1;page<=30;page++) { const chunk=await api(`pulls/${candidate.number}/files?per_page=100&page=${page}`);files.push(...chunk);if(chunk.length<100)break;if(page===30)fail('BOOTSTRAP_LEDGER_REFUSED'); }
      envelope=ledgerEnvelope({fields,path,commit,pr,files}); break;
    }
    if(!envelope)fail('BOOTSTRAP_LEDGER_REFUSED'); entries.push(envelope);
  }
  return entries;
}
async function hashFile(path) {
  const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');
}
function privateFile(path) {
  const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077)!==0)fail('BOOTSTRAP_INPUT_REFUSED');return s;
}
export async function downloadArchive({plan,directory,env=process.env,run=captured}) {
  const storage=plan.archive.storage;
  if(!plan.applyReady||!storage||env.PREVIEW_BOOTSTRAP_R2_ACCOUNT_ID!==storage.accountId||env.PREVIEW_BOOTSTRAP_R2_BUCKET!==storage.bucket||!env.PREVIEW_BOOTSTRAP_R2_ACCESS_KEY_ID||!env.PREVIEW_BOOTSTRAP_R2_SECRET_ACCESS_KEY)fail('BOOTSTRAP_STORAGE_REFUSED');
  mkdirSync(directory,{mode:0o700,recursive:true});
  const childEnv={...localEnv(),AWS_ACCESS_KEY_ID:env.PREVIEW_BOOTSTRAP_R2_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY:env.PREVIEW_BOOTSTRAP_R2_SECRET_ACCESS_KEY,AWS_DEFAULT_REGION:'auto'};
  for(const [key,file] of [[plan.archive.key,'archive.gz']]) {
    await run('aws',['s3','cp',`s3://${storage.bucket}/${key}`,join(directory,file),'--endpoint-url',`https://${storage.accountId}.r2.cloudflarestorage.com`,'--no-progress','--only-show-errors'],{env:childEnv,timeout:3600000});
    privateFile(join(directory,file));
  }
  if(await hashFile(join(directory,'archive.gz'))!==plan.archive.sha256)fail('BOOTSTRAP_ARCHIVE_REFUSED');
}
export function createRuntimeIo({repoRoot,inputDir='/inputs',workDir='/tmp/preview-bootstrap',env=process.env,run=captured}) {
  let mongod=false;
  const io={
    async prepareInputs(plan) {
      const archivePath=join(inputDir,'archive.gz');
      const archiveStat=privateFile(archivePath);
      if(await hashFile(archivePath)!==plan.archive.sha256)fail('BOOTSTRAP_ARCHIVE_REFUSED');
      const {archiveMeta}=await import('../../packages/data-model/bin/archive-meta.ts');
      const actual=await archiveMeta(createReadStream(archivePath));validateMetadata(actual,plan);
      // The producer's .meta.json is an optime receipt, a different schema.
      // Bind the exact canonical archive-meta CLI line instead; never overwrite it.
      if(actual.bytes_compressed!==archiveStat.size || createHash('sha256').update(JSON.stringify(actual)+'\n').digest('hex')!==plan.archive.metaSha256)fail('BOOTSTRAP_ARCHIVE_REFUSED');
      mkdirSync(workDir,{mode:0o700});
      const hmac=env.PREVIEW_BOOTSTRAP_HMAC_KEY;
      if(typeof hmac!=='string'||! /^(?:[0-9a-f]{2}){32,}$/i.test(hmac))fail('BOOTSTRAP_HMAC_REFUSED');
      const hmacKeyFile=join(workDir,'hmac.key');writeFileSync(hmacKeyFile,hmac,{mode:0o600,flag:'wx'});
      await run(process.execPath,[join(repoRoot,'apps/migration-loader/bin/migration-loader.ts'),'load','--archive',archivePath,'--archive-key',plan.archive.key,'--expect-db','test','--target','psql','--register',join(repoRoot,plan.register.path),'--register-status','any','--hmac-key-file',hmacKeyFile,'--scope','all','--out',join(workDir,'load'),'--check-args',...(plan.load.deferUniques?['--defer-uniques']:[])],{cwd:repoRoot,env:localEnv()});
      await run('mongod',['--bind_ip','127.0.0.1','--port','27017','--dbpath','/data/db','--setParameter','ttlMonitorEnabled=false','--fork','--logpath',join(workDir,'mongod.log')],{env:localEnv()});mongod=true;
      return {archivePath,hmacKeyFile,loadOut:join(workDir,'load'),verifyOut:join(workDir,'verify'),validated:true};
    },
    async readCredentials(){return credentialPasswords(env);},
    async connect({env:pgEnv,target}) {
      const pg=loaderRequire('pg');
      let hostnameVerified=false;
      const client=new pg.Client({host:target.host,port:target.port,database:target.physicalDatabase,user:pgEnv.PGUSER,password:pgEnv.PGPASSWORD,connectionTimeoutMillis:15000,query_timeout:120000,
        ssl:{rejectUnauthorized:true,servername:target.host,checkServerIdentity(host,cert){const error=checkServerIdentity(target.host,cert);hostnameVerified=!error&&host===target.host;return error;}}});
      try{await client.connect();}catch{await client.end().catch(()=>{});fail('BOOTSTRAP_CONNECTION_FAILED');}
      const socket=client.connection.stream;
      return {tls:{encrypted:socket.encrypted===true,authorized:socket.authorized===true,hostnameVerified,sniVerified:socket.servername===target.host},query:(...args)=>client.query(...args),exec:sql=>client.query(sql),close:()=>client.end()};
    },
    async runChild({phase,command,args,env:childEnv,cwd}) {
      try {
        await run(command,args,{env:childEnv,cwd,timeout:1800000,maxBytes:16*1024*1024});
        if(phase==='verify')verifyReport(JSON.parse(readFileSync(join(workDir,'verify','verify-report.json'),'utf8')));
        return {exitCode:0};
      }catch{return {exitCode:1};}
    },
    async dispose(){
      try{if(mongod)await run('mongod',['--dbpath','/data/db','--shutdown'],{env:localEnv()});}
      finally{rmSync(workDir,{recursive:true,force:true});}
    },
  };
  return io;
}
