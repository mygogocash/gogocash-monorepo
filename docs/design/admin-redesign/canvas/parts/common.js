    const accent = '#00805F';
    const MONO = 'ui-monospace, Menlo, monospace';
    // Copy labels: 'Copy ' + the field label with a Title-case first word lower-cased; acronyms (ID, IP, URL) and brand names keep their case.
    const copyName = function (label) { return label.replace(/^[A-Z][a-z]+\b/, function (w) { return w.toLowerCase(); }); };
    const LOOK = {
      pending: { bg: '#FDF1E4', fg: '#A35300' },
      approved: { bg: '#E7F6F0', fg: '#006B52' },
      rejected: { bg: '#FDEDE6', fg: '#C2410C' },
      neutral: { bg: '#F4F6F5', fg: '#56605C' },
      info: { bg: '#EAF0FB', fg: '#2457C5' },
      plus: { bg: '#FDE7F1', fg: '#A3195B' },
      violet: { bg: '#F1ECFB', fg: '#5B3FA8' },
      gold: { bg: '#FBF3D5', fg: '#7A5B00' }
    };

    const I = {
      home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
      wallet: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14.5h.01',
      users: 'M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.15a3.5 3.5 0 0 1 0 6.7',
      store: 'M4 9.5V20h16V9.5M3 4h18l-1.5 5.5a2.5 2.5 0 0 1-4.75.5 2.5 2.5 0 0 1-4.5 0 2.5 2.5 0 0 1-4.75-.5zM10 20v-5h4v5',
      megaphone: 'M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13',
      sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4',
      chart: 'M5 20V11M11 20V5M17 20v-6M3 20h18',
      pulse: 'M3 12h4l3-7 4 14 3-7h4',
      flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
      swap: 'M4 8h13l-3-3M20 16H7l3 3',
      clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
      tag: 'M3 12V4h8l10 10-8 8zM7.5 7.5h.01',
      refresh: 'M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4',
      receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
      search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
      gift: 'M4 11h16v9H4zM3 7h18v4H3zM12 7v13',
      lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
      plus: 'M12 5v14M5 12h14',
      user: 'M20 21v-1.5a4.5 4.5 0 0 0-4.5-4.5h-7A4.5 4.5 0 0 0 4 19.5V21M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
      shield: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z',
      alert: 'M12 9v4M12 17h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
      coins: 'M12 3c-4.4 0-8 1.3-8 3s3.6 3 8 3 8-1.3 8-3-3.6-3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6'
    };

    const SECTIONS = [
      { key: 'home', label: 'Overview', d: I.home, groups: [{ title: 'Overview', items: [['Platform dashboard', I.chart], ['Platform activity', I.pulse], ['Feature status', I.flag]] }] },
      { key: 'money', label: 'Money', d: I.wallet, groups: [
        { title: 'Payouts', items: [['Withdraw', I.wallet], ['Referral payouts', I.gift], ['Stuck reservations', I.lock]] },
        { title: 'Conversions', items: [['Conversion lists', I.swap], ['Created conversions', I.plus], ['Held conversions', I.clock], ['Untagged orders', I.tag], ['Refresh from partner', I.refresh]] },
        { title: 'Investigate', items: [['Transactions', I.receipt], ['Missing conversions', I.search]] }
      ] },
      { key: 'members', label: 'Members', d: I.users, groups: [{ title: 'Members', items: [['GoGoCash users', I.users], ['MyCashback users', I.wallet], ['MyCashback contested', I.flag]] }] },
      { key: 'brands', label: 'Brands and catalog', d: I.store, groups: [{ title: 'Brands', items: [['Brands', I.store], ['Create brand', I.plus], ['Missing conversions', I.flag]] }] },
      { key: 'growth', label: 'Growth', d: I.megaphone, groups: [{ title: 'Engagement', items: [['Quest', I.flag], ['Rewards and compensation', I.gift]] }] },
      { key: 'settings', label: 'Settings', d: I.sliders, groups: [{ title: 'Platform', items: [['Markets', I.chart], ['Fee structure', I.receipt]] }] }
    ];
    const current = SECTIONS.find(function (s) { return s.key === st.section; }) || SECTIONS[1];
    const railItem = function (s) {
      const on = s.key === current.key;
      return { label: s.label, d: s.d, pressed: on ? 'true' : 'false', bg: on ? '#E7F6F0' : 'transparent', fg: on ? accent : '#56605C', pick: function () { self.setState({ section: s.key }); } };
    };
    const shellVals = {
      sectionLabel: current.label,
      railTop: SECTIONS.slice(0, 5).map(railItem),
      railBottom: SECTIONS.slice(5).map(railItem),
      groups: current.groups.map(function (g) {
        return { title: g.title, items: g.items.map(function (pair) {
          const on = current.key === (st.navSection || 'money') && pair[0] === (st.navItem || 'Withdraw');
          return { label: pair[0], d: pair[1], current: on ? 'page' : 'false', fg: on ? '#006B52' : '#1F2421', bg: on ? '#E7F6F0' : 'transparent', iconFg: on ? accent : '#56605C', weight: on ? 700 : 400 };
        }) };
      })
    };
    const noop = function () {};
    const crumbsFor = function (extra) {
      const list = [{ label: 'Money' }, { label: 'Withdraw' }].concat(extra || [{ label: 'Somchai Jaidee' }]);
      return list.map(function (c, i) {
        const last = i === list.length - 1;
        return { label: c.label, isLink: !last, isLast: last, pick: c.pick || noop };
      });
    };

    // Blocks: one renderer for every section, so each layout only changes the arrangement.
    const BLANK = { isKv: false, isTable: false, isAttention: false, isTimeline: false, isStat: false, isEmpty: false, isDanger: false, isChips: false,
      isPair: false, isLines: false, isStats: false, isNotice: false, isDivider: false, isChart: false, isFactors: false, isForm: false,
      isBanner: false, isEditRows: false, hasResult: false, hasFormBtn2: false, isInfoCards: false, isConfirm: false, isShare: false, isBatch: false, isSteps: false, isTickAction: false,
      isTabs: false, isOffCard: false, isSkeleton: false, isToast: false };
    const mk = function (type, o) {
      const b = Object.assign({}, BLANK, { title: '', titleSize: '16px', titleLh: '24px', note: '', chip: '', status: '', statusBg: '', statusFg: '', action: '', actionBg: '#FFFFFF', actionFg: '#1F2421', actionLine: '#E6EAE8', tools: [], desc: '', collapsible: false, expanded: false, toggleText: '', toggle: noop, kvVisible: false, hasFooter: false, footer: '', hasPager: false, pagerText: '', pagerPages: '', pagerSize: '5', hasRange: false, ranges: [], hasFilters: false, filters: [], searchLabel: '', searchPlaceholder: '', hasMore: false,
        formPick: noop, formPick2: noop, hasFormBtn: true, hasHint: false, hint: '', hasActNote: false, actNote: '', hasActBtns: true, formDisabled: false, formCursor: 'pointer', formDisabled2: false, formFg2: '#1F2421', formCursor2: 'pointer', typeCols: 'repeat(auto-fit, minmax(220px, 1fr))', bannerBg: '#FFFBF5', bannerLine: '#F6D9B8', bannerFg: '#7A3E00',
        searchValue: '', emptyIcon: I.clock, hasEmptyBtn: false, emptyBtn: '', emptyPick: noop }, o || {});
      b[type] = true;
      b.hasHead = !!b.title;
      b.hasChip = !!b.chip;
      b.hasStatus = !!b.status;
      b.hasAction = !!b.action;
      b.hasNote = !!b.note;
      b.hasTools = b.tools.length > 0;
      b.hasDesc = !!b.desc;
      b.hasAnyFormBtn = !!b.hasFormBtn || !!b.hasFormBtn2;
      return b;
    };
    const untitled = function (b) {
      return Object.assign({}, b, { title: '', hasHead: false, desc: '', hasDesc: false });
    };
    const it = function (label, value, o) {
      const x = o || {};
      return { label: label, value: value, font: x.mono ? MONO : 'inherit', copy: !!x.copy, copyLabel: 'Copy ' + copyName(label), hasPill: !!x.pill, pill: x.pill || '', pillBg: x.look ? x.look.bg : '', pillFg: x.look ? x.look.fg : '' };
    };
    const kv = function (title, rows, o) {
      const x = o || {};
      const look = x.look || LOOK.approved;
      const b = mk('isKv', { title: title, rows: rows, desc: x.desc || '', action: x.action || '', status: x.status || '', statusBg: look.bg, statusFg: look.fg, footer: x.footer || '', hasFooter: !!x.footer });
      if (x.collapseKey) {
        const open = !!(st.open && st.open[x.collapseKey]);
        b.collapsible = true;
        b.expanded = open;
        b.toggleText = open ? 'Hide fields' : 'Show ' + rows.length + ' fields';
        b.toggle = function () { const n = Object.assign({}, st.open); n[x.collapseKey] = !open; self.setState({ open: n }); };
        b.kvVisible = open;
      } else {
        b.kvVisible = true;
      }
      return b;
    };
    const table = function (title, chip, minW, cols, head, rows, o) {
      const x = o || {};
      return mk('isTable', { title: title, chip: chip, minW: minW, cols: cols, head: head, rows: rows, action: x.action || '', desc: x.desc || '' });
    };
    const attention = function (title, items) {
      return mk('isAttention', { title: title, chip: items.length + ' to handle', items: items.map(function (a, i) {
        return Object.assign({ top: i ? '1px solid #E6EAE8' : '0', hasBtn2: !!a.btn2, btn2: '', pick: noop }, a);
      }) });
    };
    const timeline = function (title, items, o) {
      const x = o || {};
      return mk('isTimeline', { title: title, chip: x.chip || '', desc: x.desc || '', items: items.map(function (e, i) {
        return Object.assign({ lineBg: i === items.length - 1 ? 'transparent' : '#E6EAE8' }, e);
      }) });
    };

    // Brand cell: a 40px logo tile, the name, a caption and optional tags (Brands, owner 2026-10-15).
    const CELLX = { isLogo: false, logoText: '', logoBg: '', logoFg: '', logoSub: '', hasLogoTags: false, logoTags: [] };
    const T = function (text, o) {
      const x = o || {};
      return Object.assign({}, CELLX, { text: text, isText: true, isPill: false, isBtn: false, isBtn2: false, weight: x.strong ? 700 : 400, font: x.mono ? MONO : 'inherit', color: x.muted ? '#56605C' : '#1F2421', hasSub: !!x.sub, sub: x.sub || '', hasId: false, id: '', idCopyLabel: '', hasTag: false, tag: '', tagBg: '', tagFg: '', hasFoot: false, foot: '' });
    };
    const P = function (text, look, sub) {
      return Object.assign({}, CELLX, { text: text, isText: false, isPill: true, isBtn: false, isBtn2: false, bg: look.bg, fg: look.fg, hasSub: !!sub, sub: sub || '', hasId: false, id: '', idCopyLabel: '', hasTag: false, tag: '', tagBg: '', tagFg: '', hasFoot: false, foot: '' });
    };
    const Bt = function (text, primary, text2) {
      return Object.assign({}, CELLX, { text: text, isText: false, isPill: false, isBtn: true, line: primary ? accent : '#E6EAE8', btnBg: primary ? accent : '#FFFFFF', btnFg: primary ? '#FFFFFF' : '#1F2421',
        pick: noop, pick2: noop, isBtn2: !!text2, text2: text2 || '', line2: accent, btnBg2: accent, btnFg2: '#FFFFFF', hasSub: false, sub: '', hasId: false, id: '', idCopyLabel: '', hasTag: false, tag: '', tagBg: '', tagFg: '', hasFoot: false, foot: '' });
    };
    // Form field. Optional: status line colour, an icon inside the input, a helper line (text + pill) under it.
    // Kinds (Brands, owner 2026-10-15): input, select, text area, switch, segmented choice, upload with preview;
    // inputs can carry a unit (%, THB, days) or a copy button; any kind can carry a grey caption.
    const field = function (label, value, o) {
      const x = o || {};
      const isSwitch = typeof x.switchOn === 'boolean';
      const group = isSwitch || !!x.options || !!x.upload;
      const up = x.upload || {};
      const hasFile = !!up.name;
      return { label: label, value: value, placeholder: x.placeholder || '', isPlain: !group, isGroup: group, isInput: !x.select && !x.area && !group, isSelect: !!x.select, isArea: !!x.area, rows: String(x.rows || 3),
        flex: x.flex || '1 1 200px', change: x.change || noop,
        font: x.mono ? MONO : 'inherit', readOnly: !!x.readOnly, bg: x.readOnly ? '#F4F6F5' : '#FFFFFF', hasBtn: !!x.btn, btn: x.btn || '', btnPick: x.pick || noop,
        line: x.line || '#C9D1CD', ring: x.ring || 'none', invalid: x.invalid ? 'true' : 'false',
        hasIcon: !!x.icon, icon: x.icon || '', iconFg: x.iconFg || '#56605C', padR: x.icon ? '40px' : (x.unit ? (x.unit.length > 1 ? '60px' : '32px') : '12px'),
        hasUnit: !!x.unit, unit: x.unit || '', hasCopy: !!x.copy, copyLabel: 'Copy ' + copyName(label),
        hasHelp: !!x.help, help: x.help || '', helpFg: x.helpFg || '#56605C', hasPill: !!x.pill, pill: x.pill || '', pillBg: x.pillBg || '', pillFg: x.pillFg || '',
        hasCaption: !!x.caption, caption: x.caption || '',
        isSwitch: isSwitch, on: x.switchOn ? 'true' : 'false', switchBg: x.switchOn ? accent : '#626C67', knobX: x.switchOn ? '19px' : '3px',
        isSeg: !!x.options, options: (x.options || []).map(function (op) {
          const on = op === x.picked;
          return { label: op, on: on ? 'true' : 'false', pick: x.pickOption ? x.pickOption(op) : noop,
            bg: on ? '#FFFFFF' : 'transparent', fg: on ? '#1F2421' : '#56605C', weight: on ? 700 : 500, shadow: on ? '0 1px 2px rgba(31, 36, 33, 0.12)' : 'none' };
        }),
        isUpload: !!x.upload, up: { name: hasFile ? up.name : (up.empty || 'Drop an image here, or choose a file'), meta: up.meta || '', w: up.w || '72px', h: up.h || '72px', r: up.r || '10px',
          text: up.text || '', size: up.size || '24px', prevBg: hasFile ? (up.bg || '#E7F6F0') : '#F4F6F5', prevFg: hasFile ? (up.fg || '#006B52') : '#626C67',
          border: hasFile ? 'solid' : 'dashed', boxBg: hasFile ? '#FFFFFF' : '#FBFCFB', btn: hasFile ? 'Replace' : 'Choose file', btnLabel: (hasFile ? 'Replace ' : 'Choose file for ') + label.toLowerCase() } };
    };
    // Member cell (owner 2026-10-15): full name in bold, user ID below with a copy button.
    const memberCell = function (name, id) { return Object.assign(T(name, { strong: true }), { hasId: true, id: id, idCopyLabel: 'Copy user ID of ' + name }); };
    const row = function (cells, bg) { return { cells: cells, bg: bg || 'transparent' }; };

    // Sample data only: no real member.
    const ATTN = [
      { d: I.wallet, bg: LOOK.pending.bg, fg: LOOK.pending.fg, title: 'Withdrawal waiting for review', sub: 'Asked 2,000.00 THB on 14/10/2026 · 09:12 · GoGoCash wallet to Kasikorn Bank', amount: '1,980.00 THB to send', btn: 'Review', pick: goTo('withdrawals') },
      { d: I.search, bg: LOOK.info.bg, fg: LOOK.info.fg, title: 'Missing conversion claim not sent to the partner', sub: 'Shopee · order 2410-77310 · claimed 12/10/2026 · 18:20', amount: '1,850.00 THB order', btn: 'Review', pick: goTo('conversions') }
    ];
    const EVENTS = [
      { when: '14/10/2026 · 09:12', title: 'Asked to withdraw 2,000.00 THB', sub: 'GoGoCash wallet to Kasikorn Bank · waiting for review', dot: '#A35300' },
      { when: '10/10/2026 · 14:02', title: 'Cashback approved · 78.40 THB', sub: 'Shopee · conversion 48577', dot: '#00AA80' },
      { when: '09/10/2026 · 19:47', title: 'Cashback tracked · 28.80 THB', sub: 'Lazada · conversion 48512 · waiting for the partner', dot: '#9AA39F' },
      { when: '06/10/2026 · 14:10', title: 'Prize · 100.00 THB', sub: 'GGQ September 2026 · rank 9 · given by nok.s', dot: '#A3195B' },
      { when: '05/10/2026 · 11:20', title: 'Cashback approved · 284.80 THB', sub: 'Agoda · conversion 48390', dot: '#00AA80' },
      { when: '03/10/2026 · 08:00', title: 'Quest reward · 20.00 THB', sub: 'Daily quest · conversion 48201', dot: '#00AA80' },
      { when: '02/10/2026 · 11:05', title: 'A friend joined with their invite', sub: 'Beam Srisuk', dot: '#2457C5' },
      { when: '01/10/2026 · 16:31', title: 'Invite reward · 40.00 THB', sub: 'Nicha Wongsa made their first purchase · conversion 48110', dot: '#00AA80' },
      { when: '01/10/2026 · 00:05', title: 'GoGoPass Plus renewed · 49.00 THB', sub: 'Paid by card', dot: '#A3195B' },
      { when: '29/09/2026 · 15:20', title: 'Withdrawal approved · 2,480.00 THB sent', sub: 'MyCashback wallet to Kasikorn Bank', dot: '#00AA80' },
      { when: '20/09/2026 · 11:42', title: 'Compensation · 50.00 THB', sub: 'Cashback tracked late during the 19/09 app outage · given by ploy.k', dot: '#5B3FA8' },
      { when: '05/09/2026 · 14:30', title: 'Prize · 100.00 THB', sub: 'GGQ August 2026 · rank 12 · given by nok.s', dot: '#A3195B' }
    ];
    const MCB = [
      ['Buyer ID', 'B-20931'], ['Publisher ID', 'P-77120'], ['Email verified', 'Yes'], ['Phone verified', 'Yes'], ['Banned', 'No'], ['Rating', '4'],
      ['Re-seller', 'No'], ['Line', '—'], ['Facebook', '—'], ['Current language', 'th'], ['VIP bonus', '—'], ['Created', '14/06/2023 · 10:05:12']
    ].map(function (p) { return it(p[0], p[1]); });
    const mcb = function (collapsible) {
      return kv('MyCashback profile', MCB, { desc: 'Fields from the legacy MyCashback account.', collapseKey: collapsible ? 'mcb' : '' });
    };
    const delOk = st.delText === 'DELETE';
    // Same shape as the admin's user.userLog entries {action, at, ip}; documentation-range IPs.
    const USER_LOG = [
      ['Login', '14/10/2026', '09:05', '203.0.113.24'],
      ['Login', '13/10/2026', '08:39', '203.0.113.24'],
      ['Login', '10/10/2026', '13:55', '198.51.100.7'],
      ['Login', '09/10/2026', '19:40', '198.51.100.7'],
      ['Login', '28/09/2026', '10:01', '203.0.113.24'],
      ['Login', '26/09/2026', '20:14', '198.51.100.7'],
      ['Login', '22/09/2026', '08:47', '203.0.113.24'],
      ['Login', '18/09/2026', '21:30', '198.51.100.7'],
      ['Login', '15/09/2026', '07:58', '203.0.113.24']
    ];

    const K = {
      attention: attention('Needs attention', ATTN),
      activity: timeline('Recent activity', EVENTS.slice(0, 5), { chip: 'Newest first' }),
      activityAll: timeline('All activity', EVENTS, { chip: 'Newest first', desc: 'Withdrawals, cashback, invites and membership billing in one list, newest first.' }),
      money: kv('Money at a glance', [
        it('GoGoCash withdrawable', '990.25 THB', { pill: 'Ready to withdraw', look: LOOK.approved }),
        it('MyCashback wallet', '380.00 THB'),
        it('Cashback earned', '9,860.25 THB'),
        it('Withdrawn', '9,350.00 THB'),
        it('Pending withdrawal', '1,980.00 THB', { pill: 'Waiting for review', look: LOOK.pending })
      ]),
      personal: kv('Personal details', [
        it('Full name', 'Somchai Jaidee', { copy: true }),
        it('Username', 'somchai.p', { copy: true }),
        it('Birth date', '12/05/1994'),
        it('Gender', 'Male'),
        it('Address', '99/1 Sukhumvit Rd, Bangkok 10110, Thailand')
      ], { action: 'Edit' }),
      contacts: kv('Contacts', [
        it('Email', 'somchai@example.com', { copy: true, pill: 'Verified', look: LOOK.approved }),
        it('Phone', '+66 81 234 5678', { mono: true, copy: true, pill: 'Verified', look: LOOK.approved }),
        it('MyCashback email', 'somchai.mcb@example.com', { copy: true, pill: 'Linked', look: LOOK.neutral }),
        it('MyCashback phone', '+66 81 234 5678', { mono: true, copy: true, pill: 'Linked', look: LOOK.neutral })
      ], { action: 'Edit' }),
      account: kv('Account and IDs', [
        it('User ID', '66f1c2a9e4b07d3a1c5e8f20', { mono: true, copy: true }),
        it('Market', 'Thailand (TH)'),
        it('Account created', '02/03/2025 · 14:22:10'),
        it('Last updated', '13/10/2026 · 08:41:55'),
        it('Crypto wallet', '—', { mono: true }),
        it('Buyer ID', 'B-20931', { mono: true, copy: true }),
        it('Publisher ID', 'P-77120', { mono: true, copy: true })
      ]),
      convChips: mk('isChips', { chips: [
        { text: 'Approved 9,860.25 THB', bg: LOOK.approved.bg, fg: LOOK.approved.fg },
        { text: 'Pending 28.80 THB', bg: LOOK.pending.bg, fg: LOOK.pending.fg },
        { text: 'Rejected 45.00 THB', bg: LOOK.rejected.bg, fg: LOOK.rejected.fg }
      ] }),
      approval: table('Cashback approval needed', '1 request', '640px', '120px minmax(0, 2fr) 100px 190px', ['Amount', 'Reason', 'Conversion', 'Action'], [
        row([T('150.00 THB', { strong: true }), T('Missing order claim confirmed by support'), T('48601', { mono: true }), Bt('Reject', false, 'Approve')])
      ]),
      conversions: table('All conversions', '5 of 214', '900px', '70px minmax(0, 1.6fr) 100px 100px 110px 80px 100px 100px', ['ID', 'Offer', 'Type', 'Status', 'Sale', 'Payout', 'Member gets', 'Date'], [
        row([T('48577', { mono: true }), T('Shopee', { strong: true, sub: 'Electronics · 4% cashback' }), P('Affiliate', LOOK.neutral), P('Approved', LOOK.approved), T('2,450.00 THB'), T('98.00'), T('78.40', { strong: true }), T('10/10/2026', { sub: '14:02' })]),
        row([T('48512', { mono: true }), T('Lazada', { strong: true, sub: 'Fashion · 3% cashback' }), P('Affiliate', LOOK.neutral), P('Pending', LOOK.pending), T('1,200.00 THB'), T('36.00'), T('28.80', { strong: true }), T('09/10/2026', { sub: '19:47' })]),
        row([T('48390', { mono: true }), T('Agoda', { strong: true, sub: 'Hotels · 4% cashback' }), P('Affiliate', LOOK.neutral), P('Approved', LOOK.approved), T('8,900.00 THB'), T('356.00'), T('284.80', { strong: true }), T('05/10/2026', { sub: '11:20' })]),
        row([T('48201', { mono: true }), T('Daily quest', { strong: true, sub: 'Check in 7 days' }), P('GoGoQuest', LOOK.info), P('Approved', LOOK.approved), T('—', { muted: true }), T('20.00'), T('20.00', { strong: true }), T('03/10/2026', { sub: '08:00' })]),
        row([T('48110', { mono: true }), T('Invite reward', { strong: true, sub: 'Nicha Wongsa joined' }), P('Referral', LOOK.plus), P('Approved', LOOK.approved), T('—', { muted: true }), T('50.00'), T('50.00', { strong: true }), T('01/10/2026', { sub: '16:31' })])
      ]),
      tracking: table('Tracking links', 'Opened from Shop Now, newest first', '720px', 'minmax(0, 1fr) 60px minmax(0, 1.6fr) 110px', ['Source', 'Clicks', 'Tracking link', 'Created'], [
        row([P('Involve', LOOK.neutral, 'Shopee'), T('4'), T('https://invl.me/cl000001…', { mono: true }), T('10/10/2026', { sub: '13:58' })]),
        row([P('Optimise', LOOK.neutral, 'Agoda'), T('1'), T('https://track.optimise.net/c/…', { mono: true }), T('05/10/2026', { sub: '11:02' })]),
        row([P('Involve Xtra (tap)', LOOK.neutral, 'Lazada'), T('2'), T('https://invl.me/cl000002…', { mono: true }), T('09/10/2026', { sub: '19:40' })])
      ]),
      withdrawals: table('Withdrawal requests', '4 total', '900px', '56px 110px 110px 100px minmax(0, 1.4fr) 80px 100px 80px', ['Wallet', 'Requested', 'Sent', 'Status', 'Pay to', 'Slip', 'Date', 'Action'], [
        row([T('GGC', { strong: true }), T('2,000.00 THB'), T('1,980.00 THB', { strong: true }), P('Pending', LOOK.pending), T('Kasikorn Bank', { sub: 'Bank transfer · 0123456789' }), T('—', { muted: true }), T('14/10/2026', { sub: '09:12' }), Bt('Review', false)]),
        row([T('MCB', { strong: true }), T('2,500.00 THB'), T('2,480.00 THB', { strong: true }), P('Approved', LOOK.approved), T('Kasikorn Bank', { sub: 'Bank transfer · 0123456789' }), T('Attached'), T('28/09/2026', { sub: '10:05' }), Bt('View', false)]),
        row([T('GGC', { strong: true }), T('6,890.00 THB'), T('6,870.00 THB', { strong: true }), P('Approved', LOOK.approved), T('PromptPay (Phone)', { sub: 'PromptPay · 0812345678' }), T('Attached'), T('02/09/2026', { sub: '18:44' }), Bt('View', false)]),
        row([T('GGC', { strong: true }), T('520.00 THB'), T('500.00 THB', { strong: true }), P('Rejected', LOOK.rejected), T('SCB', { sub: 'Bank transfer · 5550001112' }), T('—', { muted: true }), T('15/08/2026', { sub: '07:30' }), Bt('View', false)])
      ]),
      payout: table('Payout methods', '2 saved', '720px', 'minmax(0, 1fr) minmax(0, 1.2fr) 140px 120px 80px', ['Bank', 'Account name', 'Account number', 'Method', 'Default'], [
        row([T('Kasikorn Bank', { strong: true }), T('Somchai Jaidee', { sub: 'สมชาย ใจดี' }), T('0123456789', { mono: true }), T('Bank transfer'), P('Default', LOOK.approved)]),
        row([T('PromptPay (Phone)', { strong: true }), T('Somchai Jaidee'), T('0812345678', { mono: true }), T('PromptPay'), T('—', { muted: true })])
      ]),
      gogopass: kv('GoGoPass Plus', [
        it('Period', '01/10/2026 to 31/10/2026'), it('Next billing', '01/11/2026 · 49.00 THB'), it('Auto-renew', 'Yes'), it('Cashback', '2%'), it('Monthly cap', '500 THB')
      ], { status: 'Active', footer: 'Open membership admin' }),
      subscription: kv('Monthly subscription', [
        it('Period', '01/10/2026 to 31/10/2026'), it('Next billing', '01/11/2026'), it('Auto-renew', 'Yes'), it('Trial', '—'), it('Grace period', '3 days')
      ], { status: 'Active', footer: 'Open subscription admin' }),
      score: mk('isStat', { title: 'Credit score', label: 'Score', value: '712', pill: 'Gold tier', pillBg: LOOK.gold.bg, pillFg: LOOK.gold.fg, sub: 'Last updated 10/10/2026', link: 'Open scoring details' }),
      billing: table('Billing history', 'Newest first', '640px', '110px minmax(0, 1.2fr) 110px 120px 110px', ['Date', 'Benefit', 'Amount', 'Payment method', 'Status'], [
        row([T('01/11/2026'), P('GoGoPass Plus', LOOK.plus), T('49.00 THB'), T('Card'), P('Scheduled', LOOK.info)]),
        row([T('01/10/2026'), P('GoGoPass Plus', LOOK.plus), T('49.00 THB'), T('Card'), P('Paid', LOOK.approved)]),
        row([T('01/09/2026'), P('GoGoPass Plus', LOOK.plus), T('49.00 THB'), T('Card'), P('Paid', LOOK.approved)])
      ]),
      invite: kv('Invite', [
        it('Invited by', 'Nobody · joined on their own'),
        it('Invite link', 'gogocash.co/?ref=K7M2QX', { mono: true, copy: true }),
        it('Friends joined', '3'),
        it('Their conversions', '5'),
        it('Earned from invites', '120.00 THB')
      ]),
      friends: table('Invited friends', '3 friends', '640px', 'minmax(0, 1.2fr) 120px 110px 120px 100px', ['Friend', 'Joined', 'Conversions', 'Earned', 'Reward'], [
        row([memberCell('Nicha Wongsa', '670a8b13c2d94e5f6a7b8c90'), T('12/09/2026'), T('2'), T('40.00 THB'), P('Done', LOOK.approved)]),
        row([memberCell('Pim Sukjai', '66ff0e7d5c4b3a2918076f5e'), T('20/09/2026'), T('3'), T('80.00 THB'), P('Done', LOOK.approved)]),
        row([memberCell('Beam Srisuk', '6694a3b2c1d0e9f8a7b6c5d4'), T('02/10/2026'), T('0'), T('0.00 THB', { muted: true }), P('Waiting', LOOK.pending)])
      ]),
      login: table('User log', USER_LOG.length + ' logins, newest first', '560px', '200px minmax(0, 1fr) 180px', ['Date and time', 'Action', 'IP'],
        USER_LOG.map(function (e) {
          return row([T(e[1], { sub: e[2] }), T(e[0]), T(e[3], { mono: true })]);
        })),
      loginEmpty: mk('isEmpty', { emptyTitle: 'No login history yet', emptyText: 'Sign-ins, sign-outs and IP addresses will show here once a session log is connected to the admin.' }),
      del: mk('isDanger', {
        delText: st.delText,
        setDel: function (e) { self.setState({ delText: e.target.value }); },
        delDisabled: !delOk,
        delBg: delOk ? '#C2410C' : '#E6EAE8',
        delFg: delOk ? '#FFFFFF' : '#626C67'
      })
    };
