const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const script = src.slice(src.indexOf('class Component'), src.lastIndexOf('</script>'));
class DCLogic { constructor(p) { this.props = p || {}; } setState(s) { this.state = Object.assign({}, this.state, s); } }
const Component = new Function('DCLogic', script + '\nreturn Component;')(DCLogic);
const c = new Component({ startView: 'hub' });
let v = c.renderVals();
console.log('hub cards:', v.cards.length, v.cards.map(x => x.title + (x.hasLink ? ' [link:' + x.link + ']' : '') + (x.isDanger ? ' [danger btn]' : '')).join(' | '));
console.log('hub crumbs:', v.crumbs.map(x => x.label + (x.isLink ? '(link)' : '') + (x.isLast ? '(last)' : '')).join(' > '));
console.log('props', v.props.length, 'isHub', v.isHub, 'isDrill', v.isDrill, 'blocks', v.blocks.length);
v.cards.forEach(function (cd, i) {
  const t = new Component({ startView: 'hub' });
  t.state = Object.assign({}, c.state);
  const vv = t.renderVals();
  vv.cards[i].open.call(null);
  const after = t.state.view;
  const nv = t.renderVals();
  console.log('card', JSON.stringify(cd.title), 'open ->', after, '| drillTitle:', JSON.stringify(nv.drillTitle), 'match:', nv.isHub ? '(stays hub)' : nv.drillTitle === cd.title);
  if (cd.isAttention) cd.items.forEach(function (a) { const t2 = new Component({ startView: 'hub' }); const v2 = t2.renderVals(); v2.cards[i].items.find(x => x.title === a.title).pick(); console.log('   attn', a.btn, '->', t2.state.view); });
});
for (const view of ['conversions','withdrawals','profile','benefits','referrals','activity','login','delete']) {
  const t = new Component({ startView: view });
  const vv = t.renderVals();
  const kinds = vv.blocks.map(function (b) { const on = ['kvVisible','isChips','isAttention','isTimeline','isStat','isEmpty','isDanger','isTable'].filter(k => b[k]); return (b.title || '(untitled)') + ':' + on.join('+') + (b.collapsible ? '(collapsible ' + b.expanded + ')' : ''); });
  console.log(view, '| title', JSON.stringify(vv.drillTitle), '| action', JSON.stringify(vv.drillAction), vv.hasDrillAction, '| crumbs', vv.crumbs.map(x => x.label + (x.isLink ? '*' : '')).join(' > '), '|', kinds.join(' ; '));
  // breadcrumb pick for member crumb returns hub
  const t3 = new Component({ startView: view }); const v3 = t3.renderVals(); v3.crumbs[2].pick(); const tb = new Component({ startView: view }); tb.renderVals().back();
  console.log('   crumb[2] ->', t3.state.view, '| back ->', tb.state.view, '| last crumb pick is noop?', v3.crumbs[3].pick.toString().replace(/\s+/g,' '));
  // check table rows cell count vs head length
  vv.blocks.filter(b => b.isTable).forEach(b => { const cols = b.cols.split(/ (?![^(]*\))/).length; b.rows.forEach((r, i) => { if (r.cells.length !== b.head.length || cols !== b.head.length) console.log('   TABLE MISMATCH', b.title, 'row', i, 'cells', r.cells.length, 'head', b.head.length, 'cols', cols); }); });
}
// delete flow
const d = new Component({ startView: 'delete' });
let dv = d.renderVals(); console.log('delete disabled initially', dv.blocks[0].delDisabled);
dv.blocks[0].setDel({ target: { value: 'DELETE' } }); dv = d.renderVals(); console.log('after typing DELETE disabled', dv.blocks[0].delDisabled, dv.blocks[0].delBg);
dv.back(); dv = d.renderVals(); console.log('after back view', d.state.view, 'delText kept', JSON.stringify(d.state.delText));
// mcb toggle
const p = new Component({ startView: 'profile' }); let pv = p.renderVals(); let m = pv.blocks.find(b => b.collapsible); console.log('mcb', m.toggleText, m.kvVisible); m.toggle(); pv = p.renderVals(); m = pv.blocks.find(b => b.collapsible); console.log('mcb after toggle', m.toggleText, m.kvVisible);
// prop change
const q = new Component({ startView: 'hub' }); q.props = { startView: 'login' }; q.componentDidUpdate({ startView: 'hub' }); console.log('componentDidUpdate ->', q.state.view);
// rail
const r = new Component({ startView: 'hub' }); let rv = r.renderVals(); rv.railTop[0].pick(); rv = r.renderVals(); console.log('rail pick home -> section', r.state.section, 'groups', rv.groups.map(g=>g.title), 'crumbs', rv.crumbs.map(c=>c.label).join('>'));
