    const H2 = { titleSize: '20px', titleLh: '28px' };
    const head = function (title, o) {
      const x = o || {};
      return mk('isHead', Object.assign({ title: title, note: x.note || '', action: x.action || '' }, x.big ? H2 : {}, x.primary ? { actionBg: accent, actionFg: '#FFFFFF', actionLine: accent } : {}));
    };
    const TONE = {
      plain: { bg: '#FFFFFF', line: '#E6EAE8', valueFg: '#1F2421' },
      green: { bg: '#F3FBF8', line: '#CDEBDF', valueFg: '#006B52' },
      amber: { bg: '#FFFBF5', line: '#F6D9B8', valueFg: '#A35300' },
      red: { bg: '#FFF8F5', line: '#F3C2AE', valueFg: '#C2410C' }
    };
    const stat = function (label, value, o) {
      const x = o || {};
      const t = TONE[x.tone || 'plain'];
      return { gridRow: x.rows ? 'span ' + x.rows : 'auto', label: label, value: value, d: x.d || I.coins, bg: t.bg, line: t.line, labelFg: '#56605C', valueFg: t.valueFg,
        hasSub: !!x.sub && !x.inline, hasInlineSub: !!x.sub && !!x.inline, sub: x.sub || '', hasBreak: !!x.breakdown, breakdown: x.breakdown || [], hasLink: !!x.link, cursor: x.link ? 'pointer' : 'default' };
    };
    const stats = function (title, items, o) {
      const x = o || {};
      return mk('isStats', Object.assign({ title: title, action: x.action || '', cols: x.cols || 'repeat(auto-fit, minmax(220px, 1fr))', stats: items }, x.big ? H2 : {}));
    };
    const pcard = function (o) {
      return Object.assign({ border: '1px solid #E6EAE8', topBorder: '1px solid #E6EAE8', titleSize: '14px', titleLh: '20px', hasSub: false, sub: '', hasPill: false, pill: '', pillBg: '', pillFg: '',
        hasBig: false, big: '', bigFont: MONO, bigFg: '#1F2421', bigCopy: true, copyLabel: '', hasList: false, list: [], hasRows: false, rows: [], hasRows2: false, rows2: [],
        hasLegacy: false, legacyLabel: '', legacyValue: '', legacyFont: 'inherit', legacyCopy: '', hasFooter: false, footer: '' }, o);
    };
    const dr = function (label, value, fg) { return { label: label, value: value, fg: fg || '#1F2421' }; };
    const ln = function (label, value, o) {
      const x = o || {};
      return { label: label, value: value, span: x.span ? '1 / -1' : 'auto', font: x.mono ? MONO : 'inherit', fg: x.fg || '#1F2421', hasText: !x.pillOnly && !x.photos,
        hasPhotos: !!x.photos, photos: x.photos || [],
        hasPill: !!x.pill, pill: x.pill || '', pillBg: x.look ? x.look.bg : '', pillFg: x.look ? x.look.fg : '', copy: !!x.copy, copyLabel: 'Copy ' + copyName(label),
        hasQr: !!x.qr, qr: x.qr || '', qrLabel: x.qrLabel || '', download: !!x.download, downloadLabel: 'Download ' + label.toLowerCase() };
    };
    const lines = function (title, parts, o) {
      const x = o || {};
      return mk('isLines', { title: title, desc: x.desc || '', parts: parts.map(function (p, i) {
        return { items: p.items, title: p.title || '', hasTitle: !!p.title, labelW: p.labelW || '140px', top: i ? '1px solid #E6EAE8' : '0' };
      }) });
    };
    const big = function (b) { return Object.assign({}, b, H2); };
    // Search + up to three labelled filters (+ More filters) between a list's title and its rows.
    const filtered = function (b, label, placeholder, selects, more) {
      return Object.assign({}, b, { hasFilters: true, searchLabel: 'Search ' + label, searchPlaceholder: placeholder, hasMore: !!more,
        filters: selects.map(function (f) { return { label: f[0], value: f[1] }; }) });
    };
    const pager = function (b, text, pages, size) { return Object.assign({}, b, { hasPager: true, pagerText: text, pagerPages: pages, pagerSize: size || '5' }); };

    // Score history: one point per month since the account opened (sample), drawn into a 600 × 180 box.
    // The time filter picks how many of the newest months to draw; the y axis fits the range shown.
    const HISTORY = [
      ['Mar', '25', 520], ['Apr', '25', 531], ['May', '25', 545], ['Jun', '25', 556], ['Jul', '25', 568], ['Aug', '25', 579], ['Sep', '25', 590],
      ['Oct', '25', 598], ['Nov', '25', 607], ['Dec', '25', 615], ['Jan', '26', 622], ['Feb', '26', 628], ['Mar', '26', 634],
      ['Apr', '26', 640], ['May', '26', 652], ['Jun', '26', 665], ['Jul', '26', 671], ['Aug', '26', 700], ['Sep', '26', 704], ['Oct', '26', 712]
    ];
    const RANGES = [['3M', 'Last 3 months', 3], ['6M', 'Last 6 months', 6], ['1Y', 'Last 12 months', 12], ['All', 'Since the account opened', HISTORY.length]];
    const rangeKey = st.scoreRange || '6M';
    const range = RANGES.find(function (r) { return r[0] === rangeKey; }) || RANGES[1];
    const shown = HISTORY.slice(-range[2]);
    const vals = shown.map(function (p) { return p[2]; });
    const lo = Math.floor((Math.min.apply(null, vals) - 10) / 50) * 50;
    const hi = Math.ceil((Math.max.apply(null, vals) + 10) / 50) * 50;
    const ticks = [];
    for (let v = hi; v >= lo; v -= 50) ticks.push(v);
    const px = function (i) { return 8 + i * (584 / (shown.length - 1)); };
    const py = function (s) { return 170 - ((s - lo) / (hi - lo)) * 160; };
    const pts = shown.map(function (p, i) { return [px(i).toFixed(1), py(p[2]).toFixed(1)]; });
    const linePath = 'M' + pts.map(function (p) { return p[0] + ' ' + p[1]; }).join('L');
    const chart = mk('isChart', {
      title: 'Score history',
      note: range[1],
      hasRange: true,
      ranges: RANGES.map(function (r) {
        const on = r[0] === range[0];
        return { label: r[0], on: on ? 'true' : 'false', pick: function () { self.setState({ scoreRange: r[0] }); },
          bg: on ? '#FFFFFF' : 'transparent', fg: on ? '#1F2421' : '#56605C', weight: on ? 700 : 500, shadow: on ? '0 1px 2px rgba(31, 36, 33, 0.12)' : 'none' };
      }),
      chartLabel: 'Credit score, ' + range[1].toLowerCase() + ': from ' + vals[0] + ' to ' + vals[vals.length - 1],
      yLabels: ticks.map(String),
      xLabels: shown.map(function (p) { return shown.length > 12 ? p[0] + ' ' + p[1] : p[0]; }),
      gridPath: ticks.map(function (v) { return 'M0 ' + py(v).toFixed(1) + 'H600'; }).join(''),
      linePath: linePath,
      areaPath: linePath + 'L' + pts[pts.length - 1][0] + ' 170L' + pts[0][0] + ' 170Z',
      dotPath: pts.map(function (p) { return 'M' + (Number(p[0]) - 3.5).toFixed(1) + ' ' + p[1] + 'a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0'; }).join('')
    });


    // Rewards and compensation · Member ID check (owner 2026-10-15). Sample member directory.
    const REWARD_MEMBERS = {
      '66f1c2a9e4b07d3a1c5e8f20': { user: 'somchai.p', name: 'Somchai Jaidee', country: 'Thailand (TH)' },
      '66e9a0b1c2d3e4f5a6b7c8d9': { user: 'mali.t', name: 'Mali Thongdee', country: 'Thailand (TH)' },
      '66d2e9b4a07c1f83e6b5d2a9': { user: 'anan.k', name: 'Anan Kaewmanee', country: 'Thailand (TH)' },
      '6689c0d4e2a7b3f19d5e0c4a': { user: 'arun.w', name: 'Arun Wongsa', country: 'Thailand (TH)' },
      '670a8b13c2d94e5f6a7b8c90': { user: 'nicha.w', name: 'Nicha Wongsa', country: 'Thailand (TH)' },
      '66ff0e7d5c4b3a2918076f5e': { user: 'pim.s', name: 'Pim Sukjai', country: 'Thailand (TH)' },
      '66d8b7a6c5d4e3f2a1b0c9d8': { user: 'krit.n', name: 'Krit Nakorn', country: 'Thailand (TH)', frozenSince: '11/10/2026' }
    };
    const ID_ICON = {
      found: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.5l2.5 2.5 4.5-5',
      bad: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5l5 5M14.5 9.5l-5 5',
      frozen: 'M4 7h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7zM4 7V6a2 2 0 0 1 2-2h9v3M15.5 13h1.5M3 3l18 18'
    };
    // Checked once the box holds a whole 24-character ID: found = green tick; not found = red cross;
    // wallet frozen = red crossed wallet and a Freeze pill. "taken" = already in the review list.
    const memberCheck = function (raw, taken) {
      const id = String(raw || '').trim().toLowerCase();
      if (!id) return { state: 'empty', id: id, member: null };
      if (id.length < 24) return { state: 'typing', id: id, member: null };
      const m = id.length === 24 ? REWARD_MEMBERS[id] : null;
      if (!m) return { state: 'unknown', id: id, member: null };
      if (m.frozenSince) return { state: 'frozen', id: id, member: m };
      if (taken && taken.indexOf(id) >= 0) return { state: 'taken', id: id, member: m };
      return { state: 'found', id: id, member: m };
    };
    const memberIdField = function (raw, change, taken) {
      const c = memberCheck(raw, taken);
      const RED = '#C2410C';
      const bad = { line: RED, ring: '0 0 0 1px ' + RED, iconFg: RED, helpFg: RED, invalid: true };
      const look = c.state === 'found' ? { line: accent, ring: '0 0 0 1px ' + accent, icon: ID_ICON.found, iconFg: accent, help: c.member.user + ' · ' + c.member.name + ' · ' + c.member.country, helpFg: '#006B52' }
        : c.state === 'frozen' ? Object.assign({ icon: ID_ICON.frozen, pill: 'Freeze', pillBg: '#FDE8E1', pillFg: '#B42318', help: c.member.user + ' · wallet frozen since ' + c.member.frozenSince + ' · can\'t receive rewards' }, bad)
        : c.state === 'taken' ? Object.assign({ icon: ID_ICON.bad, help: c.member.user + ' is already in the list below' }, bad)
        : c.state === 'unknown' ? Object.assign({ icon: ID_ICON.bad, help: c.id.length > 24 ? 'Member IDs are 24 characters' : 'No member with this ID' }, bad)
        : c.state === 'typing' ? { help: c.id.length + ' of 24 characters', helpFg: '#626C67' }
        : {};
      return { check: c, field: field('Member ID', raw, Object.assign({ mono: !!String(raw || '').trim(), flex: '1 1 100%', change: change || noop, placeholder: 'Paste the member ID from their profile' }, look)) };
    };
