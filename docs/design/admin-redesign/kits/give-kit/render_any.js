const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
// Renders one board's template to a static HTML file with the view's props and state applied.
// Usage: render_any.js <board.dc.html> '<view-json>' <out.html>   (view: {"props":{...},"state":{...}})
const file = process.argv[2], outFile = process.argv[4];
if (!file || !outFile) { console.error('usage: render_any.js <board.dc.html> <view-json> <out.html>'); process.exit(2); }
if (!fs.existsSync(file)) { console.error(file + ': no such file'); process.exit(2); }
const src = fs.readFileSync(file, 'utf8');
function parseJSON(text, what) { try { return JSON.parse(text); } catch (e) { console.error(what + ' is not valid JSON: ' + e.message); process.exit(1); } }
const view = parseJSON(process.argv[3] || '{}', 'view');
// A view must name props the board declares, so a typo cannot fall back to the default view.
const decl = parseJSON((src.match(/data-props='([^']*)'/) || [0, '{}'])[1], 'data-props');
function checkView(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) { console.error('view must be an object: {"props":{...},"state":{...}}'); process.exit(1); }
  Object.keys(v).forEach(function (k) { if (k !== 'props' && k !== 'state') { console.error('view key "' + k + '": use {"props":{...},"state":{...}}'); process.exit(1); } });
  Object.keys(v.props || {}).forEach(function (k) { const d = decl[k], x = v.props[k];
    if (!d || k === '$preview') { console.error('prop "' + k + '" is not declared; props: ' + Object.keys(decl).filter(function (n) { return n !== '$preview'; }).join(', ')); process.exit(1); }
    if (d.editor === 'enum' && d.options.indexOf(x) < 0) { console.error(k + ' "' + x + '" is not one of: ' + d.options.join(', ')); process.exit(1); } });
}
checkView(view);
let tpl = src.slice(src.indexOf('<x-dc>') + 6, src.indexOf('</x-dc>'));
const helmet = tpl.slice(tpl.indexOf('<helmet>') + 8, tpl.indexOf('</helmet>'));
tpl = tpl.slice(tpl.indexOf('</helmet>') + 9);
const script = src.slice(src.indexOf('class Component'), src.lastIndexOf('</script>'));
class DCLogic { constructor(p) { this.props = p || {}; } setState(s) { this.state = Object.assign({}, this.state, s); } }
const Component = new Function('DCLogic', script + '\nreturn Component;')(DCLogic);
// The canvas fills in each prop's default, so the render does too.
function withDefaults(decl, props) { const d = {}; Object.keys(decl).forEach(function (k) { if (k !== '$preview' && decl[k] && Object.prototype.hasOwnProperty.call(decl[k], 'default')) d[k] = decl[k].default; }); return Object.assign(d, props || {}); }
const comp = new Component(withDefaults(decl, view.props)); if (view.state) comp.state = Object.assign({}, comp.state, view.state); const vals = comp.renderVals();
const re = /<sc-for\s+list="\{\{([^}]+)\}\}"\s+as="(\w+)"[^>]*>|<\/sc-for>|<sc-if\s+value="\{\{([^}]+)\}\}"[^>]*>|<\/sc-if>/g;
const root = { kind: 'root', children: [] }; const stack = [root]; let last = 0, m;
while ((m = re.exec(tpl))) { const top = stack[stack.length - 1]; if (m.index > last) top.children.push({ kind: 'text', text: tpl.slice(last, m.index) });
  if (m[0].startsWith('<sc-for')) { const n = { kind: 'for', list: m[1], as: m[2], children: [] }; top.children.push(n); stack.push(n); }
  else if (m[0].startsWith('<sc-if')) { const n = { kind: 'if', value: m[3], children: [] }; top.children.push(n); stack.push(n); }
  else stack.pop(); last = re.lastIndex; }
root.children.push({ kind: 'text', text: tpl.slice(last) });
function res(path, sc) { const p = path.trim().split('.'); let v = p[0] in sc ? sc[p[0]] : vals[p[0]]; for (let i = 1; i < p.length; i++) v = v == null ? undefined : v[p[i]]; return v; }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }
// Boolean attributes: false removes the attribute (checked="false" would still tick the box).
const BOOL_ATTR = /^(checked|disabled|readonly|selected|required|hidden|open|multiple)$/i;
function walk(n, sc) { let o = ''; for (const c of n.children) {
  if (c.kind === 'text') o += c.text.replace(/(\s(\w[\w-]*)=")?\{\{([^}]+)\}\}/g, function (all, attr, name, path) { const v = res(path, sc); if (attr) { if (/^on[A-Z]/.test(name)) return ' data-' + name.toLowerCase() + '="fn'; if (v === undefined || v === false && BOOL_ATTR.test(name)) return ' data-omit-' + name + '="'; return attr + esc(v); } return esc(v); });
  else if (c.kind === 'for') (res(c.list, sc) || []).forEach(function (it) { o += walk(c, Object.assign({}, sc, { [c.as]: it })); });
  else if (res(c.value, sc)) o += walk(c, sc); } return o; }
// A textarea shows its content, not a value attribute; a select shows the option that matches its value.
const body = walk(root, {}).replace(/<textarea([^>]*?) value="([^"]*)"([^>]*)><\/textarea>/g, '<textarea$1$3>$2</textarea>')
  .replace(/<select([^>]*?) value="([^"]*)"([^>]*)>([\s\S]*?)<\/select>/g, function (all, a, v, b, opts) { return '<select' + a + b + '>' + opts.split('<option value="' + v + '"').join('<option selected value="' + v + '"') + '</select>'; });
const measure = `<script>window.addEventListener('load',function(){setTimeout(function(){var r=document.body.firstElementChild.getBoundingClientRect();var secs=[].slice.call(document.querySelectorAll('main section')).filter(function(s){return !s.parentElement.closest('section')}).map(function(s){var b=s.getBoundingClientRect();return (s.querySelector('h1,h2,h3')||{}).textContent+'@'+Math.round(b.top)+'-'+Math.round(b.bottom)+' x'+Math.round(b.left)+' w'+Math.round(b.width)});var pre=document.createElement('pre');pre.id='m';var fl=0;if(document.fonts)document.fonts.forEach(function(f){if(/DM Sans/.test(f.family)&&f.status==='loaded')fl++});pre.textContent='docH='+document.documentElement.scrollHeight+' dmsans='+fl+' rootH='+Math.round(r.height)+' scrollW='+document.documentElement.scrollWidth+'\\n'+secs.join('\\n');document.body.appendChild(pre);},800)});</script>`;
// The canvas serves the sample slip as /_blob/<id>. A file:// page needs the copy beside the board instead.
const slipUrl = pathToFileURL(path.resolve(path.dirname(file), 'sample-transfer-slip.jpg')).href;
const html = ('<!doctype html><html><head><meta charset="utf-8">' + helmet + '</head><body>' + body + measure + '</body></html>').replace(/\/_blob\/[\w-]+/g, function () { return slipUrl; });
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(outFile, html);
