// Показ без Wialon: откройте index.html?demo. Все машины, водители и места выдуманы. Для рабочей страницы файл можно удалить.
'use strict';
(function () {
  if (window.SpeedData.live) return;
  window.DEMO = true;
  const NOW = Math.floor(Date.now() / 1000), field = window.BRAND.limitField, can = window.BRAND.canParams[0] || 'can_speed';
  const names = ['90-AA-101 Demo Sürücü A', '90-AA-102 Demo Sürücü B', '90-AA-103', '90-AA-104 Demo Sürücü C', '90-AA-105/2', '90-AA-106 Demo Sürücü D', 'Avtobus 7', '90-AA-108'];
  const places = ['Şimal yolu, 12 km', 'Cənub yolu, 48 km', 'Dairəvi yol', 'Sahil prospekti', 'Zavod küçəsi, 5'];
  const noCan = new Set([3, 7]), rnd = n => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
  const units = names.map((nm, i) => ({ nm, id: i + 1, cls: 2, bact: 10, uacl: 0x61, lmsg: { t: NOW - 60 },
    flds: i === 1 ? { 1: { id: 1, n: field, v: '100' } } : {}, sens: noCan.has(i + 1) ? {} : { 1: { id: 1, n: 'Speed', p: can } } }));
  let rep;
  // trips of one unit inside the asked interval: two a day
  const trips = (id, from, to) => {
    const out = [], d = new Date(from * 1000); d.setHours(0, 0, 0, 0);
    for (; d / 1000 < to; d.setDate(d.getDate() + 1)) for (const h of [8, 15]) {
      const s = d / 1000 + h * 3600 + Math.floor(rnd(id + h + d / 864e5) * 5400), e = Math.min(s + 2400, NOW, to);
      if (s >= from && e > s + 600 && rnd(id * 7 + h + d / 864e5) > .45) out.push([s, e]);
    }
    return out;
  };
  const messages = (id, a, b) => {
    const out = [], top = 88 + Math.floor(rnd(id + a) * 34), len = 14 + Math.floor(rnd(id * 3 + a) * 40);
    for (let t = a, i = 0; t <= b; t += 10, i++) {
      const v = i < 25 || i > 25 + len ? 62 + (i % 9) : Math.round(82 + (top - 82) * Math.sin((i - 25) / len * Math.PI));
      out.push({ t, pos: { y: 40.3 + id * .04 + i * .0009, x: 49.2 + i * .0016, s: v }, p: noCan.has(id) ? {} : { [can]: v + (i % 3) - 1 } });
    }
    return out;
  };
  window.SpeedData._test.transport = async (svc, p) => {
    await new Promise(r => setTimeout(r, 3));
    if (svc === 'core/search_items') return { items: { avl_unit: units, avl_resource: [{ id: 10, nm: 'Demo' }],
      avl_unit_group: [{ id: 21, nm: 'Yük maşınları', u: [1, 2, 3, 4] }, { id: 22, nm: 'Şəhər', u: [5, 6, 7, 8] }] }[p.spec.itemsType] || [] };
    if (svc === 'report/exec_report') { rep = p; return { reportResult: { tables: [{ header_type: ['', 'time_begin', 'time_end', 'max_speed'], rows: p.reportObjectIdList.length }] } }; }
    if (svc === 'report/select_result_rows') return rep.reportObjectIdList.map(uid => ({ uid, r: trips(uid, rep.interval.from, rep.interval.to).map(([t1, t2]) => ({ uid, t1, t2, c: ['', {}, {}, { t: '122 km/h', v: 122 }] })) }));
    if (svc === 'messages/load_interval') return { messages: messages(p.itemId, p.timeFrom, p.timeTo) };
    if (svc === 'item/update_custom_field') return [1, {}];
    return {};
  };
  window.SpeedData._test.geocode = async a => a.map(x => places[Math.floor(x.lat * 50) % places.length]);
})();
