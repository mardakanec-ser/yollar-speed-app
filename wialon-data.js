// Data layer of the speed app for Wialon: runs in the browser inside Wialon, no server of its own.
// Wialon opens the app with ?baseUrl=…&sid=…&user=…&lang=… (or &authHash=…); the SDK is loaded from that Wialon server.
// Reads: units, their speed limits, trips (report without a saved template), messages, addresses.
// Writes one thing only, when a user edits it: the custom field BRAND.limitField of a unit (its own limit, km/h).
'use strict';
(function () {
  const B = window.BRAND, FIELD = B.limitField;
  const CAN_PARAMS = B.canParams;     // CAN speed of the trackers in use; a unit's own speed sensor goes first
  const CAN_MAX = 250;                                // 255/256 and the like = "no value" on the bus
  const GPS_MAX = 220;                                // faster than this = GPS error
  const CAN_SENSOR = /speed|sür[əe]t(?!l)|скорост/i;  // "Sürətlənmə" is acceleration, not speed
  const TODAY_TTL = 4 * 60e3;                         // today's trips are asked again after this
  // The session is moved from the address bar to this tab's storage: a copied address opens nothing, a reload still works.
  const KEY = B.id + '-open';
  let opened = location.search;
  try {
    if (/[?&](sid|authHash)=/.test(opened)) { sessionStorage.setItem(KEY, opened); history.replaceState(null, '', location.pathname); }
    else opened = sessionStorage.getItem(KEY) || opened;
  } catch (e) { /* no storage: work from the address as it is */ }
  const Q = new URLSearchParams(opened);
  const BASE = String(Q.get('baseUrl') || Q.get('hostUrl') || '').replace(/\/+$/, '');
  // Only our own Wialon server: a forged link must not make the page load code from another site
  const own = (() => { try { const u = new URL(BASE); return u.protocol === 'https:' && B.hosts.includes(u.hostname); } catch (e) { return false; } })();
  const live = own && !!(Q.get('sid') || Q.get('authHash'));
  let chain = Promise.resolve(), gen = 0, resIds = [], groupId = null;
  const units = new Map(), days = new Map();          // days: "YYYY-MM-DD" → Map(unitId → {at, trips})

  // ---------- session ----------
  function loadSdk() {
    return new Promise((ok, bad) => {
      const s = document.createElement('script');
      s.src = BASE + '/wsdk/script/wialon.js'; s.onload = ok; s.onerror = () => bad(new Error('Wialon SDK: ' + BASE));
      document.head.appendChild(s);
    });
  }
  async function connect() {
    await loadSdk();
    const sess = wialon.core.Session.getInstance(); sess.initSession(BASE);
    await new Promise((ok, bad) => {
      const cb = code => code ? bad(Object.assign(new Error('login ' + code), { code })) : ok();
      if (Q.get('authHash')) sess.loginAuthHash(Q.get('authHash'), cb); else sess.duplicate(Q.get('sid'), Q.get('user') || '', true, cb);
    });
  }
  let transport = (svc, params) => new Promise((ok, bad) => wialon.core.Remote.getInstance().remoteCall(svc, params, (code, data) =>
    code ? bad(Object.assign(new Error(`Wialon ${code} (${svc})`), { code })) : ok(data)));
  // one request at a time: a session has one report result and one message loader
  function call(svc, params) { const run = () => transport(svc, params || {}), p = chain.then(run, run); chain = p.catch(() => {}); return p; }
  const search = async (type, flags) => (await call('core/search_items', { spec: { itemsType: type, propName: 'sys_name', propValueMask: '*', sortType: 'sys_name' }, force: 1, flags, from: 0, to: 0 })).items || [];

  // ---------- units ----------
  function canParam(it) {
    const s = Object.values(it.sens || {}).filter(x => CAN_SENSOR.test(x.n) && /^\w+$/.test(x.p) && x.p !== 'speed');
    return (s.find(x => CAN_PARAMS.includes(x.p)) || s[0] || {}).p || '';
  }
  async function start() {
    if (!window.DEMO) await connect();
    const [items, res, grp] = [await search('avl_unit', 0x1 | 0x4 | 0x8 | 0x400 | 0x1000), await search('avl_resource', 0x1 | 0x4), await search('avl_unit_group', 0x1)];
    for (const it of items) {
      const f = Object.values(it.flds || {}).filter(x => x.n === FIELD).sort((a, b) => a.id - b.id)[0], v = f ? +f.v : 0;
      units.set(it.id, { id: it.id, name: it.nm.trim(), acct: it.bact || 0, canP: canParam(it), can: 0, last: (it.lmsg && it.lmsg.t) || 0,
        own: v >= 20 && v <= 170 ? v : 0, fieldId: f ? f.id : 0, edit: !!(it.uacl & 0x40), msgs: [], ver: 0 });
      units.get(it.id).can = units.get(it.id).canP ? 1 : 0;
    }
    // groups with the units this user sees; empty ones are left out
    const groups = grp.map(g => ({ id: g.id, name: g.nm.trim(), ids: (g.u || []).filter(i => units.has(i)) })).filter(g => g.ids.length)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    Object.assign(api, { _res: res.map(x => x.id), _groups: groups });
    return { units: [...units.values()], groups };
  }
  // A report runs inside a resource: first the one that owns most of the units, then the others the user sees
  function setScope(list, group) {
    const n = new Map(); for (const u of list) n.set(u.acct, (n.get(u.acct) || 0) + 1);
    resIds = [...api._res].sort((a, b) => (n.get(b) || 0) - (n.get(a) || 0)).slice(0, 6);
    const has = new Set(list.map(u => u.id)), g = api._groups.find(x => x.id === group) || api._groups.find(x => x.ids.some(i => has.has(i))); groupId = g ? g.id : null;
  }

  // ---------- trips and messages ----------
  const p2 = n => String(n).padStart(2, '0');
  const dayKey = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const dayStart = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d) / 1000; };
  const dayEnd = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d + 1) / 1000 - 1; };
  const local = t => t - new Date(t * 1000).getTimezoneOffset() * 60; // the page prints times as if they were UTC

  async function tripReport(ids, from, to) { // Map(unitId → [{t1, t2, max}])
    const c = 'time_begin,time_end,max_speed', out = new Map(ids.map(i => [i, []]));
    const tpl = { id: 0, n: 'speed_tmp', ct: 'avl_unit_group', p: '', tbl: [{ n: 'unit_group_trips', l: 'trips', c, cl: c, s: '', sl: '', p: '', sch: { f1: 0, f2: 0, t1: 0, t2: 0, m: 0, y: 0, w: 0 }, f: 0x110 }] };
    await call('report/cleanup_result', {});
    const ex = await call('report/exec_report', { reportResourceId: resIds[0], reportTemplateId: 0, reportTemplate: tpl, reportObjectId: groupId || ids[0], reportObjectSecId: 0, reportObjectIdList: ids, interval: { from, to, flags: 0 } });
    if (!ex || !ex.reportResult) throw Object.assign(new Error('report'), { code: (ex && ex.error) || 6 });
    const tb = (ex.reportResult.tables || [])[0];
    if (tb && tb.rows) {
      const col = (tb.header_type || []).indexOf('max_speed');
      const rows = await call('report/select_result_rows', { tableIndex: 0, config: { type: 'range', data: { from: 0, to: tb.rows - 1, level: 1, unitInfo: 1, rawValues: 1 } } });
      for (const r of rows || []) for (const y of r.r || []) {
        const cell = (y.c || [])[col], max = cell && typeof cell === 'object' ? +(cell.v ?? parseFloat(cell.t)) : parseFloat(cell), list = out.get(y.uid || r.uid);
        if (list && y.t1 && y.t2 > y.t1) list.push({ t1: y.t1, t2: y.t2, max: max || 0 });
      }
    }
    await call('report/cleanup_result', {});
    return out;
  }
  async function tripsOf(list, key) {
    const from = dayStart(key), to = Math.min(dayEnd(key), Math.floor(Date.now() / 1000));
    const whole = ids => new Map(ids.map(i => [i, [{ t1: from, t2: to, max: 999 }]]));  // no reports: look through the whole day
    const ids = list.map(u => u.id), h = ids.length >> 1;
    const halves = async () => new Map([...await tripsOf(list.slice(0, h), key), ...await tripsOf(list.slice(h), key)]);
    if (!resIds.length) return whole(ids);
    if (ids.length > 400) return halves();
    try { return await tripReport(ids, from, to); }
    catch (e) {
      if (e.code === 1) throw e;
      if (ids.length > 1 && (e.code === 5 || e.code === 6)) return halves();
      if (e.code === 7) { resIds.shift(); return tripsOf(list, key); } // no right to run reports in this resource
      return whole(ids);
    }
  }
  async function points(u, trip, floor) { // only the points above floor (by GPS or CAN) are kept; b = 1 when the point does not continue the previous one
    const r = await call('messages/load_interval', { itemId: u.id, timeFrom: trip.t1, timeTo: trip.t2, flags: 0x1, flagsMask: 0xFF01, loadCount: 0xFFFFFFFF });
    const out = []; let cut = 0;
    for (const m of (Array.isArray(r) ? r : r.messages) || []) {
      if (!m.pos || m.pos.s > GPS_MAX) continue;
      let c = m.p ? [u.canP, ...CAN_PARAMS].map(k => m.p[k]).find(x => typeof x === 'number' && x >= 0 && x < CAN_MAX) : undefined; // some sensors name a parameter the tracker does not send
      c = c === undefined || (c === 0 && m.pos.s > 30) ? null : Math.round(c); if (c !== null) u.can = 1; // 0 on the move = the bus was silent
      if (Math.max(m.pos.s, c || 0) <= floor) { cut = 1; continue; }
      out.push({ t: local(m.t), gps: m.pos.s, can: c, lat: m.pos.y, lon: m.pos.x, b: cut }); cut = 0;
    }
    return out;
  }
  function rebuild(u) {
    const all = [];
    for (const key of [...days.keys()].sort()) { const r = days.get(key).get(u.id); if (r) for (const t of r.trips) if (t.pts) for (const p of t.pts) all.push(p); }
    u.msgs = all; u.ver++;
  }
  // from, to: "YYYY-MM-DD"; limitOf(u) → km/h; onStep({day, done, total}) after every portion. A newer call stops the older one.
  // margin: trips are picked by their top GPS speed, for CAN a trip that comes this close to the limit is looked through too.
  async function load(list, from, to, limitOf, onStep, margin = 0) {
    const my = ++gen, keys = [];
    for (let t = dayStart(to) + 43200; keys.length < 31; t -= 86400) { const k = dayKey(new Date(t * 1000)); if (k < from) break; keys.push(k); }
    const today = dayKey(new Date());
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i], D = days.get(key) || days.set(key, new Map()).get(key), dayT = dayStart(key);
      const need = list.filter(u => u.last >= dayT && (!D.get(u.id) || (key === today && Date.now() - D.get(u.id).at > TODAY_TTL)));
      if (need.length) {
        onStep({ day: key, i, n: keys.length, done: 0, total: 0 });
        const got = await tripsOf(need, key); if (my !== gen) return false;
        for (const u of need) {
          const old = D.get(u.id), trips = got.get(u.id) || [];
          if (old) for (const t of trips) { const o = old.trips.find(x => x.t1 === t.t1 && x.t2 === t.t2); if (o) Object.assign(t, { pts: o.pts, floor: o.floor }); }
          D.set(u.id, { at: Date.now(), trips }); if (old) rebuild(u);
        }
      }
      const jobs = [];
      for (const u of list) { const lim = limitOf(u), r = D.get(u.id); if (r) for (const t of r.trips) if (t.max > lim - margin && (!t.pts || t.floor > lim)) jobs.push([u, t, Math.max(10, lim - 10)]); }
      let shown = Date.now(); const dirty = new Set();
      for (let j = 0; j < jobs.length; j++) {
        const [u, t, floor] = jobs[j], pts = await points(u, t, floor); if (my !== gen) { dirty.forEach(rebuild); return false; }
        t.pts = pts; t.floor = floor; dirty.add(u);
        if (Date.now() - shown > 1500 || j === jobs.length - 1) { dirty.forEach(rebuild); dirty.clear(); shown = Date.now(); onStep({ day: key, i, n: keys.length, done: j + 1, total: jobs.length }); }
      }
      if (i === keys.length - 1) call('messages/unload', {}).catch(() => {});
    }
    return true;
  }

  // ---------- a unit's own limit ----------
  async function setLimit(u, v) { // v = 0 → back to the general limit
    if (!v && !u.fieldId) return;
    const r = await call('item/update_custom_field', v ? { itemId: u.id, id: u.fieldId, callMode: u.fieldId ? 'update' : 'create', n: FIELD, v: String(v) } : { itemId: u.id, id: u.fieldId, callMode: 'delete' });
    u.fieldId = v ? (Array.isArray(r) ? r[0] : u.fieldId) : 0;
  }

  // ---------- addresses ----------
  const places = new Map(), failedAt = new Map(), pk = m => m.lat.toFixed(4) + ',' + m.lon.toFixed(4);
  // The SDK sends geocoding to the geocode-maps.wialon.com cloud, which does not know a Wialon Local session.
  // The Wialon server itself answers at /gis_geocode, so we ask it through its own post.html frame, as the SDK does for the API.
  let frame = null, askId = 0;
  const post = () => frame = frame || new Promise((ok, bad) => {
    const f = document.createElement('iframe'); f.hidden = true; f.src = BASE + '/wialon/post.html';
    f.onload = () => ok(f); f.onerror = bad; document.body.append(f);
  });
  let geocode = async pts => await fromServer(pts) || await new Promise(ok => wialon.util.Gis.getLocations(pts, (code, r) => ok(code || !Array.isArray(r) ? null : r)));
  let viaServer = !/(^|\.)wialon\.com$/.test((() => { try { return new URL(BASE).hostname; } catch (e) { return ''; } })()); // Wialon Hosting: the SDK is enough
  const fromServer = async pts => {
    if (!viaServer) return null;
    const f = await post(), id = ++askId, body = new URLSearchParams({ coords: JSON.stringify(pts), flags: 0, uid: wialon.core.Session.getInstance().getCurrUser().getId() });
    return new Promise(ok => {
      const end = r => { clearTimeout(t); removeEventListener('message', got); ok(r); }, t = setTimeout(() => { viaServer = false; end(null); }, 8000);
      const got = e => { if (e.source !== f.contentWindow) return; let d; try { d = JSON.parse(e.data); } catch (x) { return; } if (d.id === id) end(Array.isArray(d.text) ? d.text : null); };
      addEventListener('message', got);
      f.contentWindow.postMessage(JSON.stringify({ id, source: f.src, url: BASE + '/gis_geocode', params: String(body) }), new URL(BASE).origin);
    });
  };
  const place = m => places.get(pk(m));
  async function locate(msgs) { // → true when something new was found
    const want = new Map(); for (const m of msgs) if (!places.has(pk(m)) && !(Date.now() - failedAt.get(pk(m)) < 60e3)) want.set(pk(m), { lat: m.lat, lon: m.lon });
    const keys = [...want.keys()]; let any = false;
    for (let i = 0; i < keys.length; i += 80) {
      const part = keys.slice(i, i + 80), r = await geocode(part.map(k => want.get(k)));
      if (!r) { part.forEach(k => { failedAt.set(k, Date.now()); }); break; }
      part.forEach((k, j) => { places.set(k, String(r[j] || '').trim() || '–'); any = true; });
    }
    return any;
  }

  const forget = () => { try { sessionStorage.removeItem(KEY); } catch (e) { /* nothing was kept */ } };
  const api = window.SpeedData = { live, lang: Q.get('lang'), forget, start, setScope, load, setLimit, locate, place, dayKey, units,
    _test: { set transport(f) { transport = f; }, set geocode(f) { geocode = f; }, days } };
})();
