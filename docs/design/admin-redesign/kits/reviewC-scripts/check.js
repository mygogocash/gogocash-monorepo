const fs = require('fs');
const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
const tpl = src.slice(src.indexOf('<x-dc>') + 6, src.indexOf('</x-dc>'));
const tplStart = src.slice(0, src.indexOf('<x-dc>') + 6).split('\n').length; // line of <x-dc>
const script = src.slice(src.indexOf('class Component'), src.lastIndexOf('</script>'));
class DCLogic { constructor(p) { this.props = p || {}; } setState(s) { this.state = Object.assign({}, this.state, s); } }
const Component = new Function('DCLogic', script + '\nreturn Component;')(DCLogic);

// Parse template into a tree of sc-for / sc-if / text segments.
const re = /<sc-for\s+list="\{\{([^}]+)\}\}"\s+as="(\w+)"[^>]*>|<\/sc-for>|<sc-if\s+value="\{\{([^}]+)\}\}"[^>]*>|<\/sc-if>/g;
function lineOf(idx) { return tpl.slice(0, idx).split('\n').length + tplStart - 1; }
const root = { kind: 'root', children: [] };
const stack = [root];
let last = 0, m;
while ((m = re.exec(tpl))) {
  const top = stack[stack.length - 1];
  if (m.index > last) top.children.push({ kind: 'text', text: tpl.slice(last, m.index), start: last });
  if (m[0].startsWith('<sc-for')) { const n = { kind: 'for', list: m[1], as: m[2], children: [], line: lineOf(m.index) }; top.children.push(n); stack.push(n); }
  else if (m[0].startsWith('<sc-if')) { const n = { kind: 'if', value: m[3], children: [], line: lineOf(m.index) }; top.children.push(n); stack.push(n); }
  else { const p = stack.pop(); if ((m[0] === '</sc-for>') !== (p.kind === 'for')) throw new Error('mismatch at ' + lineOf(m.index)); }
  last = re.lastIndex;
}
if (last < tpl.length) root.children.push({ kind: 'text', text: tpl.slice(last), start: last });
if (stack.length !== 1) throw new Error('unclosed');

function resolve(path, scope) {
  const parts = path.trim().split('.');
  let v;
  if (parts[0] in scope.locals) v = scope.locals[parts[0]];
  else if (parts[0] in scope.top) v = scope.top[parts[0]];
  else return { ok: false, why: 'root ' + parts[0] + ' missing' };
  for (let i = 1; i < parts.length; i++) {
    if (v == null || typeof v !== 'object') return { ok: false, why: 'cannot read ' + parts[i] + ' of ' + v };
    if (!(parts[i] in v)) return { ok: false, why: parts[i] + ' not defined' };
    v = v[parts[i]];
  }
  return { ok: true, v };
}
const problems = new Map();
function report(view, line, msg) { const k = line + ' ' + msg; if (!problems.has(k)) problems.set(k, new Set()); problems.get(k).add(view); }
let rendered = [];
function walk(node, scope, view) {
  for (const c of node.children) {
    if (c.kind === 'text') {
      const hre = /\{\{([^}]+)\}\}/g; let h;
      while ((h = hre.exec(c.text))) {
        const line = lineOf(c.start + h.index);
        const r = resolve(h[1], scope);
        if (!r.ok) report(view, line, '{{' + h[1] + '}} ' + r.why);
        else if (r.v === undefined) report(view, line, '{{' + h[1] + '}} is undefined');
        else if (r.v === null) report(view, line, '{{' + h[1] + '}} is null');
        else if (/onClick="\{\{$|onChange="\{\{$/.test(c.text.slice(Math.max(0,h.index-12), h.index+2)) && typeof r.v !== 'function') report(view, line, 'handler {{' + h[1] + '}} not a function: ' + typeof r.v);
        else if (typeof r.v === 'object' && !Array.isArray(r.v) ) report(view, line, '{{' + h[1] + '}} is an object');
        else if (typeof r.v === 'string' && /undefined|NaN/.test(r.v)) report(view, line, '{{' + h[1] + '}} string contains undefined/NaN: ' + r.v);
      }
      rendered.push(c.text);
    } else if (c.kind === 'for') {
      const r = resolve(c.list, scope);
      if (!r.ok) { report(view, c.line, 'sc-for list {{' + c.list + '}} ' + r.why); continue; }
      if (!Array.isArray(r.v)) { report(view, c.line, 'sc-for list {{' + c.list + '}} not array: ' + typeof r.v); continue; }
      r.v.forEach(function (item) { walk(c, { top: scope.top, locals: Object.assign({}, scope.locals, { [c.as]: item }) }, view); });
    } else if (c.kind === 'if') {
      const r = resolve(c.value, scope);
      if (!r.ok) { report(view, c.line, 'sc-if {{' + c.value + '}} ' + r.why); continue; }
      if (typeof r.v !== 'boolean') report(view, c.line, 'sc-if {{' + c.value + '}} non-boolean: ' + JSON.stringify(r.v));
      if (r.v) walk(c, scope, view);
    }
  }
}
const views = ['hub','conversions','withdrawals','profile','benefits','referrals','activity','login','delete'];
const out = {};
for (const v of views) {
  for (const mcb of ['collapsed', 'open']) {
    const comp = new Component({ startView: v, mcbFields: mcb });
    const vals = comp.renderVals();
    rendered = [];
    walk(root, { top: vals, locals: {} }, v + '/' + mcb);
    out[v + '/' + mcb] = vals;
  }
}
for (const [k, vs] of problems) console.log(k, '  <-', [...vs].join(','));
console.log('problem count', problems.size);
module.exports = { Component, DCLogic };
