"""Generate 3 Score history time-filter options (project/ScoreFilterA/B/C.dc.html)."""
import pathlib, sys
root = pathlib.Path(sys.argv[1])
MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
MONTH_IDS = [f'{y}-{m:02d}' for y in (2025, 2026) for m in range(1, 13) if (y, m) >= (2025, 3) and (y, m) <= (2026, 10)]
OPTIONS = ''.join(f'<option value="{i}">{MON[int(i[5:]) - 1]} {i[:4]}</option>' for i in MONTH_IDS)

HEAD = '''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Score history filter: {name}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,700&amp;display=swap" rel="stylesheet">
<style>
body{{margin:0}}
</style>
</helmet>
<div style="padding: 24px; background: #FFFFFF; font-family: 'DM Sans', system-ui, sans-serif; color: #1F2421; font-size: 14px; line-height: 20px; font-variant-numeric: tabular-nums; min-height: 100vh; box-sizing: border-box">
  <section style="max-width: 1040px; display: flex; flex-direction: column; gap: 10px">
'''
TITLE = '''      <div style="display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto">
        <h3 style="margin: 0; font-size: 16px; line-height: 24px; font-weight: 700">Score history</h3>
        <span style="font-size: 12px; line-height: 16px; color: #6B7570">{{summary}}</span>
      </div>
'''
CHART = '''    <div style="display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 8px; padding: 16px 16px 12px; border: 1px solid #E6EAE8; border-radius: 12px">
      <div aria-hidden="true" style="display: flex; flex-direction: column; justify-content: space-between; font-size: 12px; line-height: 16px; color: #6B7570; text-align: right; padding-bottom: 22px">
        <sc-for list="{{yLabels}}" as="yl" hint-placeholder-count="4"><span>{{yl}}</span></sc-for>
      </div>
      <div style="display: flex; flex-direction: column; gap: 6px; min-width: 0">
        <svg viewBox="0 0 600 180" width="100%" role="img" aria-label="{{chartLabel}}" style="display: block">
          <path d="{{gridPath}}" fill="none" stroke="#E6EAE8" stroke-width="1"></path>
          <path d="{{areaPath}}" fill="#E7F6F0" stroke="none"></path>
          <path d="{{linePath}}" fill="none" stroke="#00805F" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"></path>
          <path d="{{dotPath}}" fill="#FFFFFF" stroke="#00805F" stroke-width="2"></path>
        </svg>
        <div aria-hidden="true" style="display: flex; justify-content: space-between; font-size: 12px; line-height: 16px; color: #6B7570">
          <sc-for list="{{xLabels}}" as="xl" hint-placeholder-count="6"><span>{{xl}}</span></sc-for>
        </div>
      </div>
    </div>
'''
TAIL = '''  </section>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1120,"height":{h}}}}}'>
class Component extends DCLogic {{
  constructor(props) {{
    super(props);
    this.state = {state};
  }}

  renderVals() {{
    const self = this;
    const st = this.state;
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    // One score per month since the account opened (March 2025). Sample data.
    const HISTORY = [
      ['2025-03', 520], ['2025-04', 531], ['2025-05', 545], ['2025-06', 556], ['2025-07', 568], ['2025-08', 579], ['2025-09', 590],
      ['2025-10', 598], ['2025-11', 607], ['2025-12', 615], ['2026-01', 622], ['2026-02', 628], ['2026-03', 634],
      ['2026-04', 640], ['2026-05', 652], ['2026-06', 665], ['2026-07', 671], ['2026-08', 700], ['2026-09', 704], ['2026-10', 712]
    ];
    const n = HISTORY.length;
    const name = function (id) {{ return MON[Number(id.slice(5)) - 1] + ' ' + id.slice(0, 4); }};
    // Presets the owner asked for; "Last year" is the previous calendar year.
    const PRESETS = [
      {{ key: '6m', label: 'Last 6 months', from: HISTORY[n - 6][0], to: HISTORY[n - 1][0] }},
      {{ key: '12m', label: 'Last 12 months', from: HISTORY[n - 12][0], to: HISTORY[n - 1][0] }},
      {{ key: 'year', label: 'Last year', from: '2025-01', to: '2025-12' }}
    ];
    const preset = PRESETS.find(function (p) {{ return p.key === st.key; }});
    const from = preset ? preset.from : (st.from <= st.to ? st.from : st.to);
    const to = preset ? preset.to : (st.from <= st.to ? st.to : st.from);
    const shown = HISTORY.filter(function (h) {{ return h[0] >= from && h[0] <= to; }});
    const summary = (preset && preset.key === 'year' ? 'Jan – Dec 2025' : name(from) + ' – ' + name(to)) + ' · ' + shown.length + ' months';

    // Chart: y axis fits the months shown; a month label gets its year at the start and in January.
    const vals = shown.map(function (h) {{ return h[1]; }});
    const lo = Math.floor((Math.min.apply(null, vals) - 10) / 50) * 50;
    const hi = Math.ceil((Math.max.apply(null, vals) + 10) / 50) * 50;
    const ticks = [];
    for (let v = hi; v >= lo; v -= 50) ticks.push(v);
    const px = function (i) {{ return shown.length === 1 ? 300 : 8 + i * (584 / (shown.length - 1)); }};
    const py = function (s) {{ return 170 - ((s - lo) / (hi - lo)) * 160; }};
    const pts = shown.map(function (h, i) {{ return [px(i).toFixed(1), py(h[1]).toFixed(1)]; }});
    const linePath = 'M' + pts.map(function (p) {{ return p[0] + ' ' + p[1]; }}).join('L');
    const chart = {{
      chartLabel: 'Credit score, ' + summary + ': from ' + vals[0] + ' to ' + vals[vals.length - 1],
      yLabels: ticks.map(String),
      xLabels: shown.map(function (h, i) {{ const m = Number(h[0].slice(5)); return MON[m - 1] + (i === 0 || m === 1 ? ' ' + h[0].slice(2, 4) : ''); }}),
      gridPath: ticks.map(function (v) {{ return 'M0 ' + py(v).toFixed(1) + 'H600'; }}).join(''),
      linePath: linePath,
      areaPath: linePath + 'L' + pts[pts.length - 1][0] + ' 170L' + pts[0][0] + ' 170Z',
      dotPath: pts.map(function (p) {{ return 'M' + (Number(p[0]) - 3.5).toFixed(1) + ' ' + p[1] + 'a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0'; }}).join('')
    }};
{body}
  }}
}}
</script>
</body>
</html>
'''
BTN = "font: inherit; cursor: pointer;"
SEL = f'style="{BTN} height: 36px; padding: 0 10px; border: 1px solid #C9D1CD; border-radius: 8px; background: #FFFFFF; color: #1F2421"'

# ---------- A · segmented presets, Custom opens two month pickers in the same row ----------
A = HEAD.format(name='A') + '''    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px">
''' + TITLE + '''      <div role="group" aria-label="Time range" style="display: flex; gap: 2px; padding: 2px; background: #F4F6F5; border: 1px solid #E6EAE8; border-radius: 8px">
        <sc-for list="{{segments}}" as="sg" hint-placeholder-count="4">
          <button type="button" aria-pressed="{{sg.on}}" onClick="{{sg.pick}}" style="''' + BTN + ''' height: 30px; padding: 0 12px; border: 0; border-radius: 6px; background: {{sg.bg}}; color: {{sg.fg}}; font-weight: {{sg.weight}}; box-shadow: {{sg.shadow}}">{{sg.label}}</button>
        </sc-for>
      </div>
    </div>
    <sc-if value="{{isCustom}}" hint-placeholder-val="{{false}}">
      <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding: 10px 12px; background: #F4F6F5; border-radius: 10px">
        <label style="display: flex; align-items: center; gap: 8px; color: #56605C">From
          <select aria-label="From month" value="{{from}}" onChange="{{setFrom}}" ''' + SEL + '''>''' + OPTIONS + '''</select>
        </label>
        <label style="display: flex; align-items: center; gap: 8px; color: #56605C">To
          <select aria-label="To month" value="{{to}}" onChange="{{setTo}}" ''' + SEL + '''>''' + OPTIONS + '''</select>
        </label>
      </div>
    </sc-if>
''' + CHART + TAIL.format(h=560, state="{ key: '6m', from: '2025-11', to: '2026-04' }", body='''    const OPTS = PRESETS.concat([{ key: 'custom', label: 'Custom' }]);
    return Object.assign({
      summary: summary,
      isCustom: !preset,
      from: from,
      to: to,
      setFrom: function (e) { self.setState({ from: e.target.value }); },
      setTo: function (e) { self.setState({ to: e.target.value }); },
      segments: OPTS.map(function (p) {
        const on = p.key === (preset ? preset.key : 'custom');
        return { label: p.label, on: on ? 'true' : 'false', pick: function () { self.setState({ key: p.key }); },
          bg: on ? '#FFFFFF' : 'transparent', fg: on ? '#1F2421' : '#56605C', weight: on ? 700 : 500, shadow: on ? '0 1px 2px rgba(31, 36, 33, 0.12)' : 'none' };
      })
    }, chart);''')

# ---------- B · one dropdown: presets on top, custom month range below ----------
B = HEAD.format(name='B') + '''    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; position: relative">
''' + TITLE + '''      <button type="button" aria-haspopup="true" aria-expanded="{{expanded}}" onClick="{{toggle}}" style="''' + BTN + ''' height: 36px; display: flex; align-items: center; gap: 8px; padding: 0 12px; border: 1px solid #E6EAE8; border-radius: 8px; background: #FFFFFF; color: #1F2421; font-weight: 500">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#56605C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"></path></svg>
        {{triggerLabel}}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>
      </button>
      <sc-if value="{{open}}" hint-placeholder-val="{{true}}">
        <div role="dialog" aria-label="Choose a time range" style="position: absolute; top: 44px; right: 0; z-index: 2; width: 300px; display: flex; flex-direction: column; padding: 6px; background: #FFFFFF; border: 1px solid #E6EAE8; border-radius: 12px; box-shadow: 0 8px 24px rgba(31, 36, 33, 0.12)">
          <sc-for list="{{menu}}" as="mi" hint-placeholder-count="3">
            <button type="button" onClick="{{mi.pick}}" style="''' + BTN + ''' display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 36px; padding: 0 10px; border: 0; border-radius: 8px; background: {{mi.bg}}; color: #1F2421; font-weight: {{mi.weight}}; text-align: left">
              <span>{{mi.label}}</span>
              <span style="font-size: 12px; color: #6B7570">{{mi.hint}}</span>
            </button>
          </sc-for>
          <div style="height: 1px; background: #E6EAE8; margin: 6px 0"></div>
          <div style="display: flex; flex-direction: column; gap: 8px; padding: 6px 10px 8px">
            <span style="font-weight: 700">Custom range</span>
            <label style="display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: center; gap: 8px; color: #56605C">From
              <select aria-label="From month" value="{{from}}" onChange="{{setFrom}}" ''' + SEL + '''>''' + OPTIONS + '''</select>
            </label>
            <label style="display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: center; gap: 8px; color: #56605C">To
              <select aria-label="To month" value="{{to}}" onChange="{{setTo}}" ''' + SEL + '''>''' + OPTIONS + '''</select>
            </label>
            <button type="button" onClick="{{applyCustom}}" style="''' + BTN + ''' height: 36px; border: 1px solid #00805F; border-radius: 8px; background: #00805F; color: #FFFFFF; font-weight: 700">Apply</button>
          </div>
        </div>
      </sc-if>
    </div>
''' + CHART + TAIL.format(h=560, state="{ key: '6m', open: true, from: '2025-11', to: '2026-04', draftFrom: '2025-11', draftTo: '2026-04' }", body='''    return Object.assign({
      summary: summary,
      open: !!st.open,
      expanded: st.open ? 'true' : 'false',
      toggle: function () { self.setState({ open: !st.open }); },
      triggerLabel: preset ? preset.label : name(from) + ' – ' + name(to),
      from: st.draftFrom,
      to: st.draftTo,
      setFrom: function (e) { self.setState({ draftFrom: e.target.value }); },
      setTo: function (e) { self.setState({ draftTo: e.target.value }); },
      applyCustom: function () { self.setState({ key: 'custom', from: st.draftFrom, to: st.draftTo, open: false }); },
      menu: PRESETS.map(function (p) {
        const on = preset && p.key === preset.key;
        return { label: (on ? '✓ ' : '') + p.label, hint: p.key === 'year' ? '2025' : name(p.from).slice(0, 3) + ' – ' + name(p.to).slice(0, 3),
          bg: on ? '#E7F6F0' : 'transparent', weight: on ? 700 : 400, pick: function () { self.setState({ key: p.key, open: false }); } };
      })
    }, chart);''')

# ---------- C · month picker: presets on the left, two years of months on the right ----------
C = HEAD.format(name='C') + '''    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; position: relative">
''' + TITLE + '''      <button type="button" aria-haspopup="true" aria-expanded="{{expanded}}" onClick="{{toggle}}" style="''' + BTN + ''' height: 36px; display: flex; align-items: center; gap: 8px; padding: 0 12px; border: 1px solid #E6EAE8; border-radius: 8px; background: #FFFFFF; color: #1F2421; font-weight: 500">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#56605C" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"></path></svg>
        {{triggerLabel}}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>
      </button>
      <sc-if value="{{open}}" hint-placeholder-val="{{true}}">
        <div role="dialog" aria-label="Choose months" style="position: absolute; top: 44px; right: 0; z-index: 2; display: flex; background: #FFFFFF; border: 1px solid #E6EAE8; border-radius: 12px; box-shadow: 0 8px 24px rgba(31, 36, 33, 0.12); overflow: hidden">
          <div style="display: flex; flex-direction: column; gap: 2px; padding: 8px; width: 170px; background: #F4F6F5; border-right: 1px solid #E6EAE8">
            <sc-for list="{{presetList}}" as="pl" hint-placeholder-count="3">
              <button type="button" onClick="{{pl.pick}}" style="''' + BTN + ''' height: 34px; padding: 0 10px; border: 0; border-radius: 8px; background: {{pl.bg}}; color: {{pl.fg}}; font-weight: {{pl.weight}}; text-align: left">{{pl.label}}</button>
            </sc-for>
          </div>
          <div style="display: flex; flex-direction: column; gap: 12px; padding: 14px 16px">
            <div style="display: flex; gap: 20px">
              <sc-for list="{{years}}" as="yr" hint-placeholder-count="2">
                <div style="display: flex; flex-direction: column; gap: 8px">
                  <span style="font-weight: 700; text-align: center">{{yr.year}}</span>
                  <div style="display: grid; grid-template-columns: repeat(3, 52px); gap: 4px">
                    <sc-for list="{{yr.months}}" as="mo" hint-placeholder-count="12">
                      <button type="button" disabled="{{mo.disabled}}" aria-pressed="{{mo.on}}" onClick="{{mo.pick}}" style="''' + BTN + ''' height: 32px; border: 0; border-radius: 8px; background: {{mo.bg}}; color: {{mo.fg}}; font-weight: {{mo.weight}}">{{mo.label}}</button>
                    </sc-for>
                  </div>
                </div>
              </sc-for>
            </div>
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 10px; border-top: 1px solid #E6EAE8">
              <span style="font-size: 12px; line-height: 16px; color: #6B7570">{{hint}}</span>
              <button type="button" onClick="{{close}}" style="''' + BTN + ''' height: 32px; padding: 0 14px; border: 1px solid #00805F; border-radius: 8px; background: #00805F; color: #FFFFFF; font-weight: 700">Done</button>
            </div>
          </div>
        </div>
      </sc-if>
    </div>
''' + CHART + TAIL.format(h=600, state="{ key: '6m', open: true, from: '2025-11', to: '2026-04', picking: 'start' }", body='''    const first = HISTORY[0][0];
    const last = HISTORY[n - 1][0];
    const years = ['2025', '2026'].map(function (y) {
      return { year: y, months: MON.map(function (m, i) {
        const id = y + '-' + String(i + 1).padStart(2, '0');
        const disabled = id < first || id > last;
        const edge = id === from || id === to;
        const inside = id > from && id < to;
        return { label: m, disabled: disabled, on: (edge || inside) ? 'true' : 'false',
          bg: edge ? '#00805F' : (inside ? '#E7F6F0' : 'transparent'),
          fg: disabled ? '#C9D1CD' : (edge ? '#FFFFFF' : (inside ? '#006B52' : '#1F2421')),
          weight: edge ? 700 : 500,
          pick: function () {
            if (st.picking === 'end' && !preset) self.setState({ to: id, picking: 'start' });
            else self.setState({ key: 'custom', from: id, to: id, picking: 'end' });
          } };
      }) };
    });
    return Object.assign({
      summary: summary,
      open: !!st.open,
      expanded: st.open ? 'true' : 'false',
      toggle: function () { self.setState({ open: !st.open }); },
      close: function () { self.setState({ open: false }); },
      triggerLabel: preset ? preset.label + ' · ' + name(from).slice(0, 3) + ' – ' + name(to) : name(from) + ' – ' + name(to),
      hint: st.picking === 'end' && !preset ? 'Now pick the last month.' : 'Pick a first month, then a last month.',
      years: years,
      presetList: PRESETS.map(function (p) {
        const on = preset && p.key === preset.key;
        return { label: p.label, bg: on ? '#FFFFFF' : 'transparent', fg: on ? '#006B52' : '#1F2421', weight: on ? 700 : 500,
          pick: function () { self.setState({ key: p.key, picking: 'start' }); } };
      })
    }, chart);''')

for name, src in [('ScoreFilterA', A), ('ScoreFilterB', B), ('ScoreFilterC', C)]:
    (root / 'project' / f'{name}.dc.html').write_text(src)
print('written')
