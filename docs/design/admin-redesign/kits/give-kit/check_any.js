const fs = require('fs');
const path = require('path');
// Checks one board's template against the views it can render: structure, holes, and props.
// Usage: check_any.js <board.dc.html> ['<views-json>']   (views: [{"props":{...},"state":{...}}, ...])
// With no views it checks the empty view and every option of every enum prop. Exit 1 when problems > 0.
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error(file ? file + ': no such file' : 'usage: check_any.js <board.dc.html> [views-json]'); process.exit(2); }
const src = fs.readFileSync(file, 'utf8');
const tpl = src.slice(src.indexOf('<x-dc>') + 6, src.indexOf('</x-dc>'));
const tplStart = src.slice(0, src.indexOf('<x-dc>') + 6).split('\n').length; // line of <x-dc>
const script = src.slice(src.indexOf('class Component'), src.lastIndexOf('</script>'));
class DCLogic { constructor(p) { this.props = p || {}; } setState(s) { this.state = Object.assign({}, this.state, s); } }
const Component = new Function('DCLogic', script + '\nreturn Component;')(DCLogic);
function lineOf(idx) { return tpl.slice(0, idx).split('\n').length + tplStart - 1; }
// A structural problem stops the check, because the template cannot be walked safely.
function fail(msg) { fs.writeSync(1, file + ': ' + msg + '\nproblem count 1\n'); process.exit(1); }
function parseJSON(text, what) { try { return JSON.parse(text); } catch (e) { fail(what + ' is not valid JSON: ' + e.message); } }

// Parse template into a tree of sc-for / sc-if / text segments.
const re = /<sc-for\s+list="\{\{([^}]+)\}\}"\s+as="(\w+)"[^>]*>|<\/sc-for>|<sc-if\s+value="\{\{([^}]+)\}\}"[^>]*>|<\/sc-if>/g;
const TAG = { for: 'sc-for', if: 'sc-if' };
const root = { kind: 'root', children: [] };
const stack = [root];
let last = 0, m;
while ((m = re.exec(tpl))) {
  const top = stack[stack.length - 1];
  if (m.index > last) top.children.push({ kind: 'text', text: tpl.slice(last, m.index), start: last });
  if (m[0].startsWith('<sc-for')) { const n = { kind: 'for', list: m[1], as: m[2], children: [], line: lineOf(m.index) }; top.children.push(n); stack.push(n); }
  else if (m[0].startsWith('<sc-if')) { const n = { kind: 'if', value: m[3], children: [], line: lineOf(m.index) }; top.children.push(n); stack.push(n); }
  else {
    if (stack.length === 1) fail('line ' + lineOf(m.index) + ': ' + m[0] + ' has no open tag');
    const p = stack.pop();
    if ((m[0] === '</sc-for>') !== (p.kind === 'for')) fail('line ' + lineOf(m.index) + ': ' + m[0] + ' closes <' + TAG[p.kind] + '> from line ' + p.line);
  }
  last = re.lastIndex;
}
if (last < tpl.length) root.children.push({ kind: 'text', text: tpl.slice(last), start: last });
if (stack.length !== 1) { const u = stack[stack.length - 1]; fail('line ' + u.line + ': <' + TAG[u.kind] + '> is never closed'); }

// Element balance (sc-for and sc-if included) and unpaired braces, checked after <helmet>.
const bodyAt = tpl.indexOf('</helmet>') < 0 ? 0 : tpl.indexOf('</helmet>') + 9;
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const open = []; const tagRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g; let t;
tagRe.lastIndex = bodyAt;
while ((t = tagRe.exec(tpl))) {
  if (!t[2] || VOID.test(t[2]) || t[3]) continue;
  if (!t[1]) { open.push({ name: t[2], at: t.index }); continue; }
  const o = open.pop();
  if (!o || o.name !== t[2]) fail('line ' + lineOf(t.index) + ': </' + t[2] + '> ' + (o ? 'closes <' + o.name + '> from line ' + lineOf(o.at) : 'has no open tag'));
}
if (open.length) { const o = open[open.length - 1]; fail('line ' + lineOf(o.at) + ': <' + o.name + '> is never closed'); }
const loose = tpl.slice(bodyAt).replace(/\{\{[^}]*\}\}/g, function (h) { return ' '.repeat(h.length); }).search(/\{\{|\}\}/);
if (loose >= 0) fail('line ' + lineOf(bodyAt + loose) + ': unpaired {{ or }}');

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
// The attribute whose value starts a hole's text, e.g. "onClick" for onClick="{{fn}}"; null in text.
function attrAt(text, idx) { const m = /(?:^|\s)([\w:-]+)="$/.exec(text.slice(Math.max(0, idx - 80), idx)); return m ? m[1] : null; }
// HTML boolean attributes take a boolean; every other attribute takes a string.
const BOOL_ATTR = /^(checked|disabled|readonly|selected|required|hidden|open|multiple)$/i;
const PATH = /^\s*[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\s*$/;
function checkValue(view, line, name, v, attr) {
  const h = '{{' + name + '}}';
  if (v === undefined) return report(view, line, h + ' is undefined');
  if (v === null) return report(view, line, h + ' is null');
  if (attr && /^on[A-Z]/.test(attr)) { if (typeof v !== 'function') report(view, line, 'handler ' + h + ' not a function: ' + typeof v); return; }
  if (typeof v === 'function') return report(view, line, h + ' is a function outside a handler');
  if (Array.isArray(v)) return report(view, line, h + ' is an array');
  if (typeof v === 'object') return report(view, line, h + ' is an object');
  if (typeof v === 'number' && !Number.isFinite(v)) return report(view, line, h + ' is ' + v);
  if (typeof v === 'boolean' && !(attr && BOOL_ATTR.test(attr))) return report(view, line, h + ' prints a boolean where a string is expected');
  if (typeof v === 'string' && /undefined|NaN/.test(v)) report(view, line, h + ' string contains undefined/NaN: ' + v);
}
function walk(node, scope, view) {
  for (const c of node.children) {
    if (c.kind === 'text') {
      const hre = /\{\{([^}]*)\}\}/g; let h;
      while ((h = hre.exec(c.text))) {
        const line = lineOf(c.start + h.index);
        if (!PATH.test(h[1])) { report(view, line, 'malformed hole {{' + h[1] + '}}: use a dotted path, not an expression'); continue; }
        const r = resolve(h[1], scope);
        if (!r.ok) report(view, line, '{{' + h[1] + '}} ' + r.why);
        else checkValue(view, line, h[1].trim(), r.v, attrAt(c.text, h.index));
      }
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

// Views are checked against the props the board declares, so a typo cannot fall back to the default view.
const decl = parseJSON((src.match(/data-props='([^']*)'/) || [0, '{}'])[1], 'data-props');
// The canvas fills in each prop's default, so the check does too.
function withDefaults(decl, props) { const d = {}; Object.keys(decl).forEach(function (k) { if (k !== '$preview' && decl[k] && Object.prototype.hasOwnProperty.call(decl[k], 'default')) d[k] = decl[k].default; }); return Object.assign(d, props || {}); }
function viewProblems(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return ['must be an object: {"props":{...},"state":{...}}'];
  const out = [];
  Object.keys(v).forEach(function (k) { if (k !== 'props' && k !== 'state') out.push('key "' + k + '" is not props or state: use {"props":{...},"state":{...}}'); });
  Object.keys(v.props || {}).forEach(function (k) { const d = decl[k], x = v.props[k];
    if (!d || k === '$preview') out.push('prop "' + k + '" is not declared');
    else if (d.editor === 'enum' && d.options.indexOf(x) < 0) out.push(k + ' "' + x + '" is not one of: ' + d.options.join(', ')); });
  return out;
}
const allViews = [{}];
Object.keys(decl).forEach(function (k) { if (decl[k] && decl[k].editor === 'enum') decl[k].options.forEach(function (o) { allViews.push({ props: { [k]: o } }); }); });
const views = process.argv[3] ? parseJSON(process.argv[3], 'views') : allViews;
if (!Array.isArray(views)) fail('views must be a JSON array');
views.forEach(function (v) {
  const key = JSON.stringify(v);
  viewProblems(v).forEach(function (msg) { report(key, 'view', msg); });
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return;
  const comp = new Component(withDefaults(decl, v.props));
  if (v.state) comp.state = Object.assign({}, comp.state, v.state);
  walk(root, { top: comp.renderVals(), locals: {} }, key);
});

// Wrapper boards: the imported board must exist, and each attribute must be one of its props and options.
const imp = /<dc-import\s+name="([^"]+)"([^>]*)>/g; let di;
while ((di = imp.exec(tpl))) {
  const line = lineOf(di.index);
  const target = path.join(path.dirname(file), di[1] + '.dc.html');
  if (!fs.existsSync(target)) { report('import', line, '<dc-import name="' + di[1] + '">: no ' + di[1] + '.dc.html'); continue; }
  const tp = parseJSON((fs.readFileSync(target, 'utf8').match(/data-props='([^']*)'/) || [0, '{}'])[1], 'data-props of ' + di[1]);
  di[2].replace(/([\w-]+)="([^"]*)"/g, function (a, k, x) {
    if (k === 'hint-size') return;
    const prop = k.replace(/-(\w)/g, function (_, ch) { return ch.toUpperCase(); });
    const d = tp[prop];
    if (!d || prop === '$preview') report('import', line, k + ' is not a prop of ' + di[1]);
    else if (d.editor === 'enum' && d.options.indexOf(x) < 0) report('import', line, k + '="' + x + '" is not one of: ' + d.options.join(', '));
  });
}

for (const [k, vs] of problems) console.log(k, '  <-', [...vs].join(','));
console.log('problem count', problems.size);
process.exitCode = problems.size > 0 ? 1 : 0;
module.exports = { Component, DCLogic };
