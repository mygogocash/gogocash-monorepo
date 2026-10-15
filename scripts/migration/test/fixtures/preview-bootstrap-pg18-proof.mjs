// Opt-in diagnostic: only inside the disposable, networkless rehearsal image.
// It deliberately does not call bootstrap execute or simulate provider TLS.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { captured, verifyReport, validateMetadata } from '../../preview-bootstrap-io.mjs';
import { OWNER_CAPABILITIES_SQL, PRECHECK_SQL, POSTCHECK_SQL, FACTS_SQL } from '../../preview-bootstrap-runtime.mjs';
import { parseRoleManifest } from '../../../../packages/db/src/roles/role-diff.ts';
import { archiveOf, cleanDocs } from '../../../../apps/migration-loader/test/support/loader-archive.ts';
import { archiveMeta } from '../../../../packages/data-model/bin/archive-meta.ts';
import { createReadStream } from 'node:fs';

process.umask(0o077);
const loaderRequire=createRequire(new URL('../../../../apps/migration-loader/package.json',import.meta.url));
const pg=loaderRequire('pg');
if(process.env.PREVIEW_BOOTSTRAP_REHEARSAL!=='synthetic-networkless')throw new Error('REHEARSAL_CONTEXT_REQUIRED');
const root='/app',socket='/run/pgsock',ownerName='bootstrap_fixture_owner';
const files={open:'etl-load-open',defaults:'etl-load-defaults',close:'etl-load-close',roles:'roles',handoff:'admin-definer-owner'};
const sql=id=>readFileSync(`${root}/packages/db/roles/${files[id]}.sql`,'utf8');
const cleanEnv={PATH:process.env.PATH,LANG:'C.UTF-8',HOME:'/nonexistent'};
const connect=async(user,database)=>{const c=new pg.Client({host:socket,user,database,connectionTimeoutMillis:5000,query_timeout:120000});await c.connect();return c;};
const roleExpectations=parseRoleManifest(sql('roles')).roles.map(r=>({name:r.name,can_login:r.attributes.LOGIN,can_inherit:r.attributes.INHERIT,can_superuser:r.attributes.SUPERUSER,can_createdb:r.attributes.CREATEDB,can_createrole:r.attributes.CREATEROLE,can_replication:r.attributes.REPLICATION,can_bypassrls:r.attributes.BYPASSRLS}));
const receipt={scope:'isolated-synthetic-pg18-unix-socket',providerTls:'NOT_TESTED',providerRouting:'NOT_TESTED',previewDatabaseTouched:false,cases:[]};
let mongod=false,admin;
let phase='initialize';
try {
  mkdirSync('/work/proof',{mode:0o700});
  const archivePath='/work/proof/synthetic.archive.gz',hmacPath='/work/proof/hmac.key';
  writeFileSync(archivePath,gzipSync(archiveOf(cleanDocs(),{oplog:[]})),{mode:0o600});
  writeFileSync(hmacPath,randomBytes(32).toString('hex'),{mode:0o600});
  const meta=await archiveMeta(createReadStream(archivePath));
  // The established fixture is for gogocash/scratch, not the preview charter.
  assert.throws(()=>validateMetadata(meta,{archive:{sha256:meta.sha256},load:{oplogMode:'empty-oplog-fallback'}}),/BOOTSTRAP_ARCHIVE_REFUSED/);
  receipt.incompatibleFixtureRefused=true;
  await captured('mongod',['--bind_ip','127.0.0.1','--port','27017','--dbpath','/data/db','--setParameter','ttlMonitorEnabled=false','--fork','--logpath','/work/proof/mongod.log'],{env:cleanEnv});mongod=true;
  admin=await connect('postgres','postgres');
  const version=(await admin.query("SELECT current_setting('server_version_num')::integer AS version")).rows[0].version;
  assert.equal(version,180006);receipt.serverVersion=version;
  receipt.psqlVersion=(await captured('psql',['--version'],{env:cleanEnv})).trim();assert.match(receipt.psqlVersion,/\b18\.6\b/);
  assert.equal((await admin.query('SELECT count(*)::integer AS n FROM pg_roles WHERE rolname=$1',[ownerName])).rows[0].n,0);
  await admin.query('CREATE ROLE bootstrap_fixture_owner LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS');
  await admin.query('ALTER DATABASE postgres OWNER TO bootstrap_fixture_owner');
  for(const name of ['bootstrap_failure_open','bootstrap_failure_load'])await admin.query(`CREATE DATABASE ${name} OWNER bootstrap_fixture_owner TEMPLATE template0 LOCALE_PROVIDER builtin LOCALE 'C.UTF-8'`);
  for(const [database,injection] of [['postgres',null],['bootstrap_failure_open','after-open'],['bootstrap_failure_load','after-load']]) {
    phase=`${database}:setup`;
    const owner=await connect(ownerName,database);
    const result={database,injection,loaded:false,verified:false,closed:false,deferredUniques:false};
    let windowMayBeOpen=false,primary=null;
    const cleanupFailures=[];
    try {
      await owner.query(sql('roles'));await owner.query('CREATE EXTENSION pg_trgm');
      const facts=(await owner.query(FACTS_SQL)).rows[0];
      assert.equal(facts.session_user,ownerName);assert.equal(facts.can_createrole,true);assert.equal(facts.role_superuser,false);
      const caps=(await owner.query(OWNER_CAPABILITIES_SQL,[JSON.stringify(roleExpectations)])).rows[0];assert.ok(Object.values(caps).every(v=>v===true));
      const pre=(await owner.query(PRECHECK_SQL)).rows[0];
      for(const key of ['locked','extension_ready','database_create_closed','schema_create_closed','loader_ownership_cleared'])assert.equal(pre[key],true,key);
      assert.equal(pre.schema_count,10);assert.equal(pre.app_tables,0);
      for(const user of ['etl_loader','verify_ro']) {const c=await connect(user,database);try{const f=(await c.query(FACTS_SQL)).rows[0];assert.equal(f.session_user,user);assert.equal(f.execution_role,user);assert.equal(f.role_superuser,false);}finally{await c.end();}}
      phase=`${database}:open`;windowMayBeOpen=true;
      await owner.query(sql('open'));await owner.query(sql('defaults'));
      if(injection==='after-open')throw new Error('INJECTED_AFTER_OPEN');
      const out=`/work/proof/${database}`;
      mkdirSync(out,{mode:0o700});
      const key=`mongo/synthetic-${new Date().toISOString().replace(/[:.]/g,'').replace(/\d{3}Z$/,'Z')}.archive.gz`;
      const common=['--archive',archivePath,'--archive-key',key,'--expect-db','gogocash','--target','psql','--register-status','any','--hmac-key-file',hmacPath,'--scope','all'];
      phase=`${database}:load`;
      await captured(process.execPath,[`${root}/apps/migration-loader/bin/migration-loader.ts`,'load',...common,'--out',`${out}/load`,'--defer-uniques'],{cwd:root,env:{...cleanEnv,PGHOST:socket,PGUSER:'etl_loader',PGDATABASE:database},timeout:300000,maxBytes:16*1024*1024});
      const load=JSON.parse(readFileSync(`${out}/load/load-report.json`,'utf8'));assert.equal(load.result,'PASS');result.loaded=true;
      assert.ok(load.constraints.some(c=>c.result==='SKIPPED'&&c.reason==='deferred-empty-oplog'));result.deferredUniques=true;
      const owned=(await owner.query("SELECT count(*)::integer AS n FROM pg_class WHERE relowner=to_regrole('etl_loader')")).rows[0].n;assert.ok(owned>0);
      if(injection==='after-load')throw new Error('INJECTED_AFTER_LOAD');
      phase=`${database}:verify`;
      await captured(process.execPath,[`${root}/apps/migration-loader/bin/migration-loader.ts`,'verify',...common,'--load-report',`${out}/load/load-report.json`,'--out',`${out}/verify`],{cwd:root,env:{...cleanEnv,PGHOST:socket,PGUSER:'verify_ro',PGDATABASE:database},timeout:300000,maxBytes:16*1024*1024});
      verifyReport(JSON.parse(readFileSync(`${out}/verify/verify-report.json`,'utf8')));result.verified=true;
    }catch(error){primary=/^INJECTED_AFTER_(?:OPEN|LOAD)$/.test(error.message)?error.message:'UNEXPECTED_FAILURE';}
    finally {
      if(windowMayBeOpen)for(const id of ['close','roles','handoff']){try{await owner.query('ROLLBACK');await owner.query(sql(id));}catch{cleanupFailures.push(id);}}
      try{
        await owner.query('ROLLBACK');const post=(await owner.query(POSTCHECK_SQL)).rows[0];
        for(const name of ['database_create_closed','schema_create_closed','loader_ownership_cleared','verifier_select'])assert.equal(post[name],true,name);
        assert.equal(post.execution_role,ownerName);if(result.loaded)assert.equal(post.app_schema_count,8);
        result.closed=true;
      }catch{cleanupFailures.push('postcheck');}
      await owner.end();
    }
    result.primary=primary;result.cleanupFailures=cleanupFailures;
    receipt.cases.push(result);
    assert.equal(cleanupFailures.length,0);
    if(injection)assert.equal(primary,`INJECTED_${injection.replaceAll('-','_').toUpperCase()}`);
    else {assert.equal(primary,null);assert.equal(result.verified,true);}
  }
  receipt.status='PASS';
}catch(error){receipt.status='FAIL';receipt.failure={phase,code:typeof error.code==='string'&&/^[A-Z0-9_]+$/.test(error.code)?error.code:'CHECK_FAILED'};process.exitCode=1;}
finally {
  if(admin)await admin.end().catch(()=>{receipt.status='FAIL';process.exitCode=1;});
  if(mongod)await captured('mongod',['--dbpath','/data/db','--shutdown'],{env:cleanEnv}).catch(()=>{receipt.status='FAIL';process.exitCode=1;});
  console.log(JSON.stringify(receipt));
}
