import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const workflow=readFileSync(new URL('../../../.depot/workflows/preview-bootstrap.yml',import.meta.url),'utf8');
function guard(env) {
  const block=workflow.split('      - name: Guard dispatch\n')[1]?.split('\n      - name:')[0];
  assert.ok(block,'guard step exists');
  const script=block.split('        run: |\n')[1].split('\n').filter(line=>line.trim()).map(line=>line.slice(10)).join('\n');
  return spawnSync('bash',['-c',script],{env:{PATH:process.env.PATH,GITHUB_REF:'refs/heads/main',GITHUB_ACTOR:'KunanonJ',BOOTSTRAP_OPERATION:'plan',BOOTSTRAP_SHA:'a'.repeat(40),BOOTSTRAP_CONFIRM:'',BOOTSTRAP_MANIFEST:'TEMPLATE.json',...env},encoding:'utf8'});
}
test('dispatch guard refuses malformed/ref/actor inputs before checkout or secrets',()=>{
  for(const env of [{GITHUB_REF:'refs/heads/feature'},{BOOTSTRAP_SHA:'a'.repeat(40)+'\n'},{BOOTSTRAP_OPERATION:'apply',BOOTSTRAP_CONFIRM:'b'.repeat(64),GITHUB_ACTOR:'other'},{BOOTSTRAP_OPERATION:'apply'},{BOOTSTRAP_MANIFEST:'../../private'},{BOOTSTRAP_OPERATION:'shell'}]) {
    assert.notEqual(guard(env).status,0,JSON.stringify(env));
  }
  assert.equal(guard({}).status,0);
  assert.equal(guard({BOOTSTRAP_OPERATION:'apply',BOOTSTRAP_CONFIRM:'b'.repeat(64)}).status,0);
});
test('dispatch is manual only and secrets stay after authorization in distinct stages',()=>{
  assert.match(workflow,/workflow_dispatch:/);assert.doesNotMatch(workflow,/^  (?:push|pull_request|schedule):/m);
  assert.ok(workflow.indexOf('name: Authorize reviewed plan')<workflow.indexOf('secrets.PREVIEW_BOOTSTRAP_R2_'));
  assert.ok(workflow.indexOf('name: Fetch exact preview archive')<workflow.indexOf('secrets.PREVIEW_BOOTSTRAP_OWNER_PASSWORD'));
  assert.doesNotMatch(workflow,/\$\{\{ inputs\.[^}]+\}\}[^\n]*[;&]/);
  assert.match(workflow,/release-readiness\.mjs --strict/);assert.match(workflow,/persist-credentials: false/);
  assert.match(workflow,/--env PREVIEW_BOOTSTRAP_OWNER_PASSWORD/);assert.doesNotMatch(workflow,/--env PREVIEW_BOOTSTRAP_OWNER_PASSWORD=/);
  assert.match(workflow,/--cap-drop ALL/);assert.match(workflow,/--read-only/);assert.doesNotMatch(workflow,/docker (?:push|login)/);
});
