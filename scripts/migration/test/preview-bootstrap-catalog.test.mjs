// Catalog behavior proof on the existing embedded PostgreSQL engine. This does
// not substitute for the required real PG18/libpq/TLS/container rehearsal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { OWNER_CAPABILITIES_SQL, PRECHECK_SQL, POSTCHECK_SQL } from '../preview-bootstrap-runtime.mjs';
import { parseRoleManifest } from '../../../packages/db/src/roles/role-diff.ts';
const sql=name=>readFileSync(new URL(`../../../packages/db/roles/${name}.sql`,import.meta.url),'utf8');
const loaderRequire=createRequire(new URL('../../../apps/migration-loader/package.json',import.meta.url));
const {PGlite}=loaderRequire('@electric-sql/pglite');
const roles=parseRoleManifest(sql('roles')).roles.map(r=>({name:r.name,can_login:r.attributes.LOGIN,can_inherit:r.attributes.INHERIT,can_superuser:r.attributes.SUPERUSER,can_createdb:r.attributes.CREATEDB,can_createrole:r.attributes.CREATEROLE,can_replication:r.attributes.REPLICATION,can_bypassrls:r.attributes.BYPASSRLS}));

test('real catalog probes accept the canonical empty ownership baseline and detect unrelated ownership',async()=>{
  const db=new PGlite();
  try {
    await db.exec(sql('roles'));
    const caps=(await db.query(OWNER_CAPABILITIES_SQL,[JSON.stringify(roles)])).rows[0];
    assert.ok(Object.values(caps).every(v=>v===true));
    assert.equal((await db.query(PRECHECK_SQL)).rows[0].loader_ownership_cleared,true);
    await db.exec('CREATE TABLE public.bootstrap_unrelated_fixture(id integer); ALTER TABLE public.bootstrap_unrelated_fixture OWNER TO etl_loader;');
    assert.equal((await db.query(PRECHECK_SQL)).rows[0].loader_ownership_cleared,false);
    assert.equal((await db.query(POSTCHECK_SQL)).rows[0].loader_ownership_cleared,false);
  }finally{await db.close();}
});
test('default ACL ownership is outside REASSIGN OWNED scope and survives canonical defaults',async()=>{
  const db=new PGlite();
  try {
    await db.exec(sql('roles'));await db.exec(sql('etl-load-defaults'));
    const count=(await db.query("SELECT count(*)::integer AS n FROM pg_catalog.pg_default_acl WHERE defaclrole=to_regrole('etl_loader')")).rows[0].n;
    assert.ok(count>0);
    assert.equal((await db.query(POSTCHECK_SQL)).rows[0].loader_ownership_cleared,true);
  }finally{await db.close();}
});
test('CREATEROLE without canonical grant authority fails actual capability probes',async()=>{
  const db=new PGlite();
  try {
    await db.exec(sql('roles'));
    await db.exec('CREATE ROLE bootstrap_unprivileged_owner LOGIN CREATEROLE;');
    // This embedded engine denies direct catalog reads by default. Its built-in
    // read role lets the fixture inspect catalogs without granting ADMIN/CREATE.
    await db.exec('GRANT pg_read_all_data TO bootstrap_unprivileged_owner;');
    await db.exec('SET ROLE bootstrap_unprivileged_owner;');
    const row=(await db.query(OWNER_CAPABILITIES_SQL,[JSON.stringify(roles)])).rows[0];
    assert.equal(row.role_admin_ready,false);assert.equal(row.database_grants_ready,false);assert.equal(row.schema_grants_ready,false);
  }finally{await db.close();}
});
