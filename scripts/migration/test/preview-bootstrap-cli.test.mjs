import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../preview-bootstrap.mjs';

async function invoke(args) {
  const out=[],err=[];
  const original={log:console.log,error:console.error,fetch:globalThis.fetch,umask:process.umask()};
  let requests=0;
  console.log=value=>out.push(JSON.parse(value));console.error=value=>err.push(JSON.parse(value));
  globalThis.fetch=()=>{requests++;throw new Error('unexpected network request');};
  try{return {code:await main(args),out,err,requests};}
  finally{console.log=original.log;console.error=original.error;globalThis.fetch=original.fetch;process.umask(original.umask);}
}

test('real CLI defaults to an inert local plan with no authority lookup',async()=>{
  const result=await invoke(['--source-sha','a'.repeat(40)]);
  assert.equal(result.code,0);assert.equal(result.requests,0);assert.deepEqual(result.err,[]);
  assert.equal(result.out[0].status,'PLAN');assert.equal(result.out[0].applyReady,false);
  assert.ok(result.out[0].applyBlockers.includes('OWNER_PRINCIPAL_PENDING'));
});
test('real CLI refuses the pending charter before any authority network request',async()=>{
  const ref=process.env.GITHUB_REF,actor=process.env.GITHUB_ACTOR;
  process.env.GITHUB_REF='refs/heads/main';process.env.GITHUB_ACTOR='KunanonJ';
  try{
    const result=await invoke(['--operation','authorize','--source-sha','a'.repeat(40),'--confirm-plan-digest','b'.repeat(64)]);
    assert.equal(result.code,1);assert.equal(result.requests,0);assert.deepEqual(result.out,[]);
    assert.deepEqual(result.err,[{status:'BLOCKED',code:'BOOTSTRAP_PLAN_INCOMPLETE'}]);
  }finally{if(ref===undefined)delete process.env.GITHUB_REF;else process.env.GITHUB_REF=ref;if(actor===undefined)delete process.env.GITHUB_ACTOR;else process.env.GITHUB_ACTOR=actor;}
});
