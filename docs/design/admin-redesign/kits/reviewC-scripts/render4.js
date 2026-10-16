const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const view = process.argv[3] || 'hub';
const outFile = process.argv[4];
let tpl = src.slice(src.indexOf('<x-dc>') + 6, src.indexOf('</x-dc>'));
const helmet = tpl.slice(tpl.indexOf('<helmet>') + 8, tpl.indexOf('</helmet>'));
tpl = tpl.slice(tpl.indexOf('</helmet>') + 9);
const script = src.slice(src.indexOf('class Component'), src.lastIndexOf('</script>'));
class DCLogic { constructor(p) { this.props = p || {}; } setState(s) { this.state = Object.assign({}, this.state, s); } }
const Component = new Function('DCLogic', script + '\nreturn Component;')(DCLogic);
const vals = new Component({ startView: view, startStep: view }).renderVals();
const re = /<sc-for\s+list="\{\{([^}]+)\}\}"\s+as="(\w+)"[^>]*>|<\/sc-for>|<sc-if\s+value="\{\{([^}]+)\}\}"[^>]*>|<\/sc-if>/g;
const root = { kind: 'root', children: [] }; const stack = [root]; let last = 0, m;
while ((m = re.exec(tpl))) { const top = stack[stack.length - 1]; if (m.index > last) top.children.push({ kind: 'text', text: tpl.slice(last, m.index) });
  if (m[0].startsWith('<sc-for')) { const n = { kind: 'for', list: m[1], as: m[2], children: [] }; top.children.push(n); stack.push(n); }
  else if (m[0].startsWith('<sc-if')) { const n = { kind: 'if', value: m[3], children: [] }; top.children.push(n); stack.push(n); }
  else stack.pop(); last = re.lastIndex; }
root.children.push({ kind: 'text', text: tpl.slice(last) });
function res(path, sc) { const p = path.trim().split('.'); let v = p[0] in sc ? sc[p[0]] : vals[p[0]]; for (let i = 1; i < p.length; i++) v = v == null ? undefined : v[p[i]]; return v; }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }
function walk(n, sc) { let o = ''; for (const c of n.children) {
  if (c.kind === 'text') o += c.text.replace(/(\s(\w[\w-]*)=")?\{\{([^}]+)\}\}/g, function (all, attr, name, path) { const v = res(path, sc); if (attr) { if (/^on[A-Z]/.test(name)) return ' data-' + name.toLowerCase() + '="fn'; if (v === undefined || v === false && name === 'disabled') return ' data-omit-' + name + '="'; return attr + esc(v); } return esc(v); });
  else if (c.kind === 'for') (res(c.list, sc) || []).forEach(function (it) { o += walk(c, Object.assign({}, sc, { [c.as]: it })); });
  else if (res(c.value, sc)) o += walk(c, sc); } return o; }
const body = walk(root, {});
const measure = `<script>window.addEventListener('load',function(){setTimeout(function(){var r=document.body.firstElementChild.getBoundingClientRect();var secs=[].slice.call(document.querySelectorAll('main section')).filter(function(s){return !s.parentElement.closest('section')}).map(function(s){var b=s.getBoundingClientRect();return (s.querySelector('h1,h2,h3')||{}).textContent+'@'+Math.round(b.top)+'-'+Math.round(b.bottom)+' x'+Math.round(b.left)+' w'+Math.round(b.width)});var pre=document.createElement('pre');pre.id='m';pre.textContent='docH='+document.documentElement.scrollHeight+' rootH='+Math.round(r.height)+' scrollW='+document.documentElement.scrollWidth+'\\n'+secs.join('\\n');document.body.appendChild(pre);},800)});</script>`;
fs.writeFileSync(outFile, '<!doctype html><html><head><meta charset="utf-8">' + helmet + '</head><body>' + body + measure + '</body></html>');
