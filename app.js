// 現地の書類の画面(施工者がNotionの案件のリンクから開く・2026-12-16〜 現地の書類 専任)
// 設計 = 社内の仕組み/現地の書類/設計_v3.md 2-5・2-6・3-1・10章
// ・入れた物は1つ押すごとに端末に残す(電池切れ・閉じても続きから)
// ・送る物は「送信待ち」に入れてから送る。電波が戻ったら・画面を開いたら出て行く
// ・送れたら、端末の中身(署名・メール)はすぐ消す
(function () {
'use strict';
const APP_VER = '1';
const API_MAIN = (window.GENCHI_CONFIG && window.GENCHI_CONFIG.api) || ''; // config.js(置き場が決まったら書く)
const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const API = (isLocal && new URLSearchParams(location.search).get('api')) || API_MAIN;
const DOCNAME = { check: '作業完了チェック表', juryo: '受領書', tsuika: '追加費用確認書・領収書', henkin: '返金証明書', kaitori: '買取契約書', mitsumori: '見積書' };

// ───── 端末に残す(どれも失敗しても画面は動く) ─────
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const h = new URLSearchParams(location.hash.slice(1));
const P = h.get('p') || '', K = h.get('k') || '';
const dev = ls.get('gs_dev') || (() => { const d = 'd' + Math.random().toString(36).slice(2, 10); ls.set('gs_dev', d); return d; })();
const kc = 'gs_case_' + P, kd = doc => 'gs_draft_' + P + '_' + doc;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = s => document.querySelector(s);
let app = $('#app');
// 入れている途中は画面を描き直さず(打っている欄が消えないように)、下のボタンだけ確かめ直す
function refreshFoot() {
  const real = app, tmp = document.createElement('div'); app = tmp;
  try { render(); } catch (e) {} finally { app = real; }
  const nf = tmp.querySelector('.foot'), of = real.querySelector('.foot');
  if (nf && of && nf.innerHTML !== of.innerHTML) of.innerHTML = nf.innerHTML;
}

let C = null;           // 案件の中身(窓口から・端末に覚えた物)
let fresh = false;      // 今取り直した中身か
let view = 'docs', cur = null; // cur = 書いている書類の下書き
let busy = false;
let needName = false, lastView = '';

// ───── 窓口へ ─────
async function call(body, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 25000);
  try {
    const r = await fetch(API, { method: 'POST', body: JSON.stringify(body), signal: ac.signal, redirect: 'follow' });
    return await r.json();
  } finally { clearTimeout(t); }
}

// ───── 送信待ち ─────
const outbox = () => ls.get('gs_out', []);
const setOut = a => ls.set('gs_out', a);
let flushing = false;
async function flush() {
  if (flushing || !navigator.onLine) return;
  flushing = true;
  try {
    for (const it of outbox()) {
      if (it.hold) continue;
      let r;
      try { r = await call(Object.assign({}, it.body, { a: 'send', v: APP_VER, quick: true }), 70000); }
      catch (e) { break; } // 電波・窓口が止まっている → 次の機会に
      const list = outbox(), i = list.findIndex(x => x.t === it.t);
      if (i < 0) continue;
      if (r && r.ok) {
        list.splice(i, 1); setOut(list);
        const done = ls.get('gs_done_' + it.p, []); done.push({ doc: it.doc, no: r.no, at: new Date().toISOString(), mail: r.mail, test: r.test, mode: it.mode, amount: it.amount, n: it.n, t: it.t, unit: it.unit, prepay: it.prepay, units: it.units });
        ls.set('gs_done_' + it.p, done.slice(-30));
        const dr = ls.get('gs_draft_' + it.p + '_' + it.doc, null); if (dr && dr.t === it.t) ls.del('gs_draft_' + it.p + '_' + it.doc); // 追加は1つの案件に何枚もある(同意の記録・お会計)。書いている別の追加の下書きは消さない
        if (it.p === P) toast(DOCNAME[it.doc] + 'を受け付けました(' + r.no + ')');
        // PDFとメールを作る頼み(待たない。失敗しても窓口の10分ごとのやり直しが作る)
        if (r.queued && r.mail !== 'なし') call({ a: 'finish', p: it.p, k: it.body.k, t: it.t }, 120000).catch(() => {});
      } else if (r && r.code === 'already') {
        list[i].hold = 'already'; list[i].msg = r.error; setOut(list);
      } else if (r && (r.code === 'old')) {
        list[i].msg = r.error; setOut(list); updateApp(); break;
      } else if (r && (r.stop || r.code === 'notion' || r.code === 'shop' || r.code === 'busy')) {
        list[i].msg = r.error; setOut(list); break; // 窓口側の都合 → あとでもう一度
      } else {
        list[i].hold = 'error'; list[i].msg = (r && r.error) || '送れませんでした'; setOut(list);
      }
    }
  } finally { flushing = false; if (!app.querySelector('[data-wait]')) render(); } // 送った直後の画面(お預かりしました)は消さない
}
function queue(doc, d, opt) {
  opt = opt || {};
  const body = {
    p: P, k: K, t: d.t, doc: doc, staff: me().name, dev: dev, signedAt: d.signedAt,
    items: d.items, note: d.note, models: d.models, units: d.units,
    signer: { role: d.signer, name: d.signerName || '', why: d.signerWhy || '' }, sign: d.sign || '',
    email: d.email, emailEdited: !!d.emailEdited, noMail: !!d.noMail, fix: !!d.fix, more: !!d.more,
    x: d.x ? JSON.parse(JSON.stringify(d.x)) : undefined // お金の書類の中身(窓口が計算し直す)
  };
  const list = outbox().filter(x => x.t !== d.t);
  const mode = d.x && d.x.mode, amount = opt.amount != null ? opt.amount : mode === 'none' ? 0 : doc === 'tsuika' ? MONEY.tsuika.total(d.x) : doc === 'kaitori' ? kaitoriTotalOf(d.x) : doc === 'henkin' ? +d.x.amount || 0 : '';
  list.push({ t: d.t, p: P, doc: doc, label: label(), at: new Date().toISOString(), body: body, mode: mode, amount: amount, n: doc === 'kaitori' && d.x ? d.x.units.length : '',
    unit: doc === 'tsuika' && d.x ? +d.x.unit || 0 : undefined, prepay: doc === 'tsuika' && d.x ? !!d.x.prepay : undefined, units: d.units });
  if (!setOut(list)) { alert('スマホの空きが足りず、送信待ちに入れられませんでした。予備の紙で書いてください。'); return false; }
  if (!opt.noDraft) { d.queued = true; saveDraft(doc, d); }
  return true;
}
const label = () => C ? (C.no ? '#' + C.no : '番号なし') + (C.name ? ' ' + C.name.slice(0, 1) + '様' : '') : '';

// ───── 自分の名前 ─────
const me = () => ls.get('gs_me', { name: '' });

// ───── 下書き ─────
function newDraft(doc) {
  const d = { t: uid(), doc: doc, started: new Date().toISOString(), note: '', signer: '', sign: '', strokes: [], email: C.email || '', emailEdited: false, noMail: false, marked: false };
  if (doc === 'check') d.items = C.items.map(() => ({ ok: null, why: '' }));
  if (MONEY[doc]) d.x = MONEY[doc].init();
  if (doc === 'juryo') d.models = (C.models.length ? C.models : [{ maker: '', model: '', qty: 1 }]).map(m => ({ maker: m.maker, model: m.model, qty: m.qty, orig: m.qty, why: '' }));
  return d;
}
const saveDraft = (doc, d) => ls.set(kd(doc), d);
const getDraft = doc => ls.get(kd(doc), null);

// ───── はじめ ─────
async function start() {
  if ('serviceWorker' in navigator && !isLocal || ('serviceWorker' in navigator && new URLSearchParams(location.search).get('sw'))) {
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => { const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) bar('新しい版になりました', '開き直す', () => { w.postMessage('skip'); location.reload(); }); }); });
    }).catch(() => {});
  }
  if (!P || !K) return msg('リンクが正しくありません', 'Notionの案件のページの「📄 書類を書く」から開いてください。', true);
  if (!API) return msg('まだ使えません', '窓口の準備ができていません。予備の紙で書いてください。');
  C = ls.get(kc, null);
  if (C) render();
  await load();
  flush();
  window.addEventListener('hashchange', () => location.reload()); // 同じタブで別の案件のリンクを開いた(#の後ろだけ変わる)時は読み直す
  window.addEventListener('online', () => { load(); flush(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) flush(); });
  setInterval(flush, 30000);
}
let loading = false;
async function load() {
  if (!navigator.onLine) { if (!C) msg('電波がありません', 'この案件はまだ一度も開いていないので、ここでは書けません。予備の紙で書いてください。'); else render(); return; }
  let r;
  loading = true; if (C) render();
  try { r = await call({ a: 'case', p: P, k: K, v: APP_VER }, 20000); }
  catch (e) { loading = false; if (!C) msg('窓口に届きません', '電波の良い所で開き直すか、予備の紙で書いてください。'); else render(); return; }
  loading = false;
  if (r.stop) return msg('今日は予備の紙で書いてください', r.error || '画面を止めています。', true);
  if (!r.ok) { if (r.code === 'link') { ls.del(kc); return msg('開けません', r.error); } if (!C) return msg('開けません', r.error); render(); return; }
  if (r.screenOk && r.screenOk.indexOf(APP_VER) < 0) updateApp();
  C = r; fresh = true; ls.set(kc, Object.assign({}, r, { email: '' })); // メールは端末に長く残さない(書いている下書きの中だけ)
  C.email = r.email;
  pruneLocal();
  render();
}
// 窓口の一覧に無くなった(取り消し・試しの片付け)送った記録は、端末からも消す。送ったばかり(10分)の物は残す(窓口の一覧より先に端末が知っている)
function pruneLocal() {
  const made = C.made || [], has = no => made.some(m => m.no === no), now = Date.now();
  const at = v => { const t = /T/.test(v || '') ? new Date(v) : new Date(String(v || '').replace(' ', 'T') + '+09:00'); return isNaN(t) ? 0 : t.getTime(); };
  const done = ls.get('gs_done_' + P, []), keep = done.filter(x => has(x.no) || now - at(x.at) < 10 * 60e3);
  if (keep.length !== done.length) ls.set('gs_done_' + P, keep);
  const recent = keep.some(x => now - at(x.at) < 10 * 60e3);
  if (!recent && !made.some(m => (m.doc === 'tsuika' && m.mode === 'paid') || (m.doc === 'kaitori' && m.mode === 'buy'))) ls.del('gs_okaikei_' + P);
  if (!recent && !made.some(m => m.doc === 'tsuika' || m.doc === 'henkin') && !C.visitEnd) ls.del('gs_owari_' + P);
  // 同意ずみ(この端末で同意した物): 窓口でお会計・取りやめ・取り消しになった物は外す(送信待ちと、送ったばかりの物は残す)
  const paidT = done.filter(x => x.t && (x.mode === 'paid' || x.mode === 'cancel')).map(x => x.t);
  const ag = ls.get('gs_agreed_' + P, []), keepA = ag.filter(a => outbox().some(x => x.t === a.t) || made.some(m => m.t === a.t && m.mode === 'agreed') || (paidT.indexOf(a.t) < 0 && !made.some(m => m.t === a.t) && now - at(a.savedAt) < 10 * 60e3));
  if (keepA.length !== ag.length) ls.set('gs_agreed_' + P, keepA);
  // 前の版(v13まで)の下書きで、同意の署名まで済んで止まっている追加は、同意ずみの一覧へ移す
  const od = ls.get(kd('tsuika'), null);
  if (od && !od.queued && od.x && od.x.mode === 'paid' && od.x.stage === 'agreed' && od.sign) { if (od.x.unit == null || od.x.unit === '') od.x.unit = 0; agreeToList(od); }
}
function updateApp() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.getRegistration().then(reg => reg && reg.update()).catch(() => {});
  bar('画面を新しくします', '開き直す', () => location.reload());
}

// ───── 画面 ─────
function msg(title, body, noEscape) { app.innerHTML = `<div class="view center"><h1 class="title">${esc(title)}</h1><p class="muted">${esc(body)}</p><button class="btn ghost" onclick="location.reload()">開き直す</button>${noEscape ? '' : escapeHtmlBlock(inApp())}</div>`; }
function head() {
  const ob = outbox(), mine = ob.filter(x => x.p === P), other = ob.filter(x => x.p !== P);
  const ban = [];
  if (C.test) ban.push(`<div class="ban test">試し中: メールはお客様に届かず、社内に届きます</div>`);
  if (!fresh) ban.push(navigator.onLine && loading ? `<div class="ban wait">最新の中身を読んでいます…(数秒かかることがあります)</div>` : `<div class="ban warn">電波がありません。${esc((C.at || '').slice(5, 16))} に覚えた中身です</div>`);
  if (other.length) ban.push(`<div class="ban warn">ほかの案件の送信待ちが ${other.length}件あります(${esc(other.map(x => x.label).join('・'))})。電波のある所でこの画面を開いておいてください</div>`);
  if (mine.length) ban.push(`<div class="ban wait">この案件の送信待ち ${mine.length}件。電波が戻ると送ります<button class="link" data-act="flush">今送る</button></div>`);
  return `<header class="case"><div class="case-no">${esc(C.no ? 'ご注文 #' + C.no : C.draft ? '下書き ' + C.draft : '番号なし')}<span>${esc(C.kind)}</span></div>
  <div class="case-sub">${esc(C.day || '')}　${esc(C.base || '')}　${esc(C.name ? C.name + ' 様' : '')}</div></header>${ban.join('')}`;
}
let painting = false;
// 描いている最中に、消える欄の blur などから描き直しが重ならないようにする
function render() { if (painting) return; painting = true; try { render0(); } finally { painting = false; } }
function render0() {
  if (!C) return;
  if (view !== lastView) { hideToast(); lastView = view; } // 画面が変わったら、前の画面の知らせは消す
  if (!C.write && view !== 'docs') view = 'docs';
  if (view === 'docs' || !cur) return renderDocs();
  if (view === 'tsitem') return renderItem();
  if (view === 'check') return renderCheck();
  if (view === 'juryo') return renderJuryo();
  if (view === 'okaikei') return renderOkaikei();
  if (view === 'cust') return MONEY[cur.doc] ? MONEY[cur.doc].cust() : renderCust();
  if (MONEY[view]) return MONEY[view].edit();
}
// ───── 今日やること(上から順に)・12/16 嵐さんOKの形 ─────
// 交換・工事のみ = ①追加 → ②買取 → ③お会計 → ④チェック表。新規・クリーニング = ①追加 → ②お会計 → ③チェック表
// 再訪 = ①追加 → ②お会計 → ③これで終わる。配送 = 受領書。現地見積もり = 見積書。返金は小さい行から
const STEPNAME = { tsuika: '追加費用', kaitori: '買取', okaikei: 'お会計', check: '作業完了チェック表', juryo: '受領書', mitsumori: '見積書', owari: 'これで終わる' };
const STEPHINT = { tsuika: '工事の前に聞く', kaitori: '古いエアコン', okaikei: '①②のあと・差額を1回だけ', check: '最後に・お客様のサイン', juryo: 'お届けした商品を確かめる', mitsumori: '機種と工事を選んでメールで送る', owari: '書類のメールをまとめて送ります' };
const CIRC = ['①', '②', '③', '④', '⑤'];
function steps() {
  const ds = C.docs || [];
  if (ds.indexOf('mitsumori') >= 0) return ['mitsumori'];
  if (ds.indexOf('juryo') >= 0) return ['juryo'];
  const later = isLater();
  // 2回目からの訪問(日延べ): 前の訪問で済んだ事は「前回までに済んだ事」に出し、今日やる事だけを並べる
  let s = ds.filter(d => d === 'tsuika' || d === 'kaitori');
  if (later) s = s.filter(d => d === 'tsuika' ? tsSt().k !== 'todo' : kaitoriNow());
  if (s.length) s.push('okaikei');
  if (ds.indexOf('check') >= 0) { if (!later || !checkRecs().length || unitsLeft().length || checkNow() || workLeftAny()) s.push('check'); }
  else if (s.length) s.push('owari');
  return s;
}
const atMs = v => { const t = /T/.test(v || '') ? new Date(v) : new Date(String(v || '').replace(' ', 'T') + '+09:00'); return isNaN(t) ? 0 : t.getTime(); };
// ───── 日延べ・先払い(12/18 Fableの設計・総括OK) ─────
// 追加は「同意」「お金」「作業」を分けて持つ。同意の署名の時に窓口へ同意の記録を送り、お会計の時に同じ通し札で続きを送る(番号は同じ)
// 訪問の区切り = 「今日はここまで」「これで終わる」を押した時刻と、今日の0時の遅い方。区切りより前は「前回までに済んだ事」
const NU = () => Math.max(1, +(C && C.units) || 1);
const allUnits = () => Array.from({ length: NU() }, (_, i) => i + 1);
const unitName = u => +u ? +u + '台目' : '全部の台';
const tsShort = u => NU() > 1 ? '追加(' + unitName(u) + ')' : '追加';
const tsLong = u => NU() > 1 ? '追加費用(' + unitName(u) + ')' : '追加費用';
const jd = v => { const t = atMs(v); return t ? new Date(t + 9 * 3600e3) : null; };
const md = v => { const d = jd(v); return d ? (d.getUTCMonth() + 1) + '/' + d.getUTCDate() : ''; };
const hm = v => { const d = jd(v); return d ? String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') : ''; };
const fam = n => String(n || '').split(/[\s　]+/)[0];
function visitStart() {
  const d = new Date(Date.now() + 9 * 3600e3), d0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 9 * 3600e3;
  return Math.max(d0, atMs(C && C.visitEnd), atMs(ls.get('gs_owari_' + P, '')));
}
const allRecs = () => (C.made || []).concat(ls.get('gs_done_' + P, []));
const isLater = () => allRecs().some(m => atMs(m.at) && atMs(m.at) < visitStart());
const visitRecs = () => allRecs().filter(m => atMs(m.at) >= visitStart()).concat(outbox().filter(x => x.p === P));
const agreedLocal = () => ls.get('gs_agreed_' + P, []);
// 追加の一覧(窓口の一覧・この端末の同意・送った記録・送信待ちを、通し札で1つにまとめる)
function tsItems() {
  const m = {}, order = [];
  const put = (t, o) => { if (!t) return; if (!m[t]) { m[t] = { t: t, unit: 0 }; order.push(t); } Object.keys(o).forEach(k => { if (o[k] !== undefined) m[t][k] = o[k]; }); };
  (C.made || []).filter(x => x.doc === 'tsuika' && x.mode !== 'none').forEach(x => put(x.t || x.no, { no: x.no, unit: x.unit || 0, total: x.amount, at: x.at, by: x.by, mode: x.mode, prepay: !!x.prepay, refunded: !!x.refunded, ag: x.ag || undefined, agreedAt: x.ag ? x.ag.agreedAt : undefined }));
  agreedLocal().forEach(a => { const s0 = m[a.t]; if (s0 && s0.mode !== 'agreed') return; put(a.t, { unit: a.unit, total: a.total, agreedAt: a.agreedAt, by: a.by, local: a, mode: 'agreed', at: s0 ? s0.at : a.agreedAt }); });
  ls.get('gs_done_' + P, []).filter(x => x.doc === 'tsuika' && x.t && (x.mode === 'paid' || x.mode === 'cancel')).forEach(x => put(x.t, { mode: x.mode, no: x.no, total: x.amount, prepay: !!x.prepay, at: x.at, unit: x.unit }));
  outbox().filter(x => x.p === P && x.doc === 'tsuika' && x.mode !== 'none').forEach(x => { const s0 = m[x.t]; put(x.t, { q: x, wait: x.hold ? 'hold' : 'wait', mode: x.mode === 'agreed' ? (s0 && s0.mode !== 'agreed' ? s0.mode : 'agreed') : x.mode, total: x.amount, unit: x.unit, prepay: x.mode === 'paid' ? !!x.prepay : undefined, at: s0 && s0.at || x.at, agreedAt: s0 && s0.agreedAt || (x.body && x.body.x && x.body.x.agreedAt) }); });
  return order.map(t => m[t]).sort((a, b) => (+a.unit || 0) - (+b.unit || 0) || atMs(a.at) - atMs(b.at));
}
const goMap = () => ls.get('gs_go_' + P, {});
const needsGo = it => it.mode === 'agreed' && atMs(it.agreedAt || it.at) < visitStart() && !(goMap()[it.t] && atMs(goMap()[it.t]) >= visitStart());
const itemsNow = () => tsItems().filter(it => it.wait || it.mode === 'agreed' || atMs(it.at) >= visitStart() || (it.mode === 'paid' && workLeftOf(it) && !isLater()));
const noneNow = doc => allRecs().some(x => x.doc === doc && x.mode === 'none' && atMs(x.at) >= visitStart()) || outbox().some(x => x.p === P && x.doc === doc && x.mode === 'none');
const tsDraft = () => { const d = getDraft('tsuika'); return d && !d.queued && d.x && d.x.mode === 'paid' ? d : null; };
function tsSt() {
  const its = itemsNow(), dr = tsDraft();
  const hq = its.find(it => it.wait === 'hold');
  if (hq) return { k: 'hold', its: its, q: hq.q };
  if (dr) return { k: 'draft', its: its, dr: dr };
  if (its.some(needsGo)) return { k: 'go', its: its };
  if (its.length) return { k: 'items', its: its };
  const q = outbox().find(x => x.p === P && x.doc === 'tsuika' && x.mode === 'none');
  if (q) return { k: q.hold ? 'hold' : 'wait', q: q, its: its };
  if (noneNow('tsuika')) return { k: 'none', its: its };
  return { k: 'todo', its: its };
}
function tsItemLabel(it) {
  const y = yen(it.total);
  if (it.mode === 'agreed') return '同意ずみ ' + y + (it.agreedAt || it.by ? '(' + [md(it.agreedAt || it.at), fam(it.by)].filter(Boolean).join(' ') + ')' : '') + '・お会計まだ' + (it.wait ? '(送信待ち)' : '');
  if (it.mode === 'cancel') return '取りやめ(現金なし・カスタマーへ)' + (it.wait ? '(送信待ち)' : '');
  if (it.wait) return '送信待ち ' + y + (it.prepay ? '(先にお預かり)' : '');
  if (it.refunded) return '返金ずみ ' + y;
  if (it.prepay && workLeftOf(it)) return 'お会計ずみ ' + y + '・作業はまだ(先にお預かり)';
  return '受け付けました ' + y;
}
// ①の中身: 追加ごとに1行(2台の時は台ごと)
function tsStepBody(st) {
  let h = '';
  st.its.forEach(it => {
    const okish = !it.wait && it.mode !== 'cancel';
    h += `<div class="status-row"><p class="result ${okish ? '' : 'wait'}">${okish ? '<span class="check" aria-hidden="true"></span>' : ''}<span>${NU() > 1 ? `<b class="item-name">${esc(unitName(it.unit))}</b> ` : ''}${esc(tsItemLabel(it))}${it.no ? ` <small>${esc(it.no)}</small>` : ''}</span></p>${it.mode === 'cancel' || it.refunded ? '' : `<button class="text-button change" data-act="tsitem" data-t="${esc(it.t)}">直す</button>`}</div>`;
    if (needsGo(it)) h += `<div class="card go"><p>${esc(md(it.agreedAt || it.at))} ${esc(hm(it.agreedAt || it.at))} にお客様の同意をもらっています。中身と額が同じなら、署名は要りません。</p><div class="choices"><button class="choice" data-act="tsgo" data-t="${esc(it.t)}">このまま進む</button><button class="choice small-choice" data-act="tsfix" data-t="${esc(it.t)}">中身を直す(署名をもらい直します)</button></div></div>`;
    if (it.wait === 'hold' && it.q) h += holdHtml(it.q);
  });
  if (st.dr) h += `<div class="status-row"><p class="result todo"><span>${NU() > 1 && st.dr.x.unit !== '' && st.dr.x.unit != null ? `<b class="item-name">${esc(unitName(st.dr.x.unit))}</b> ` : ''}書きかけ(お客様の同意はまだ)</span></p><button class="text-button change" data-act="open" data-doc="tsuika">続きを書く</button></div>`;
  if (st.k === 'none') h += `<div class="status-row"><p class="result"><span class="check" aria-hidden="true"></span><span>なし</span></p><button class="text-button change" data-act="open" data-doc="tsuika">直す</button></div>`;
  if ((st.k === 'wait' || st.k === 'hold') && st.q && !st.its.length) h += `<div class="status-row"><p class="result wait"><span>${st.k === 'hold' ? '送れていません' : '送信待ち(電波が戻ると送ります)'}</span></p></div>${st.k === 'hold' ? holdHtml(st.q) : ''}`;
  if (!st.dr && (st.its.length || st.k === 'none')) h += `<button class="text-button more" data-act="more">もう1つ追加する</button>`;
  return h;
}
// チェック表(台ごと): 窓口の一覧・送った記録・送信待ち
function checkRecs() {
  const r = [];
  (C.made || []).filter(m => m.doc === 'check').forEach(m => r.push({ no: m.no, at: m.at, units: m.units || [], by: m.by }));
  ls.get('gs_done_' + P, []).filter(x => x.doc === 'check').forEach(x => { if (!r.some(y => y.no === x.no)) r.push({ no: x.no, at: x.at, units: unitsSub(x.units) }); });
  outbox().filter(x => x.p === P && x.doc === 'check').forEach(x => r.push({ at: x.at, units: unitsSub(x.units), wait: true }));
  return r;
}
const unitsSub = us => (us || []).length && us.length < NU() ? us : [];
const unitsAfter = us => allUnits().filter(u => unitsLeft().concat(unitsLeft().length ? [] : allUnits()).indexOf(u) >= 0 && us.indexOf(u) < 0);
function coveredUnits(after) { const c = {}; checkRecs().filter(r => !after || atMs(r.at) >= atMs(after)).forEach(r => (r.units.length ? r.units : allUnits()).forEach(u => { c[u] = 1; })); return c; }
const unitsLeft = () => { if (!checkRecs().length) return []; const c = coveredUnits(); return allUnits().filter(u => !c[u]); };
const checkNow = () => checkRecs().some(r => r.wait || atMs(r.at) >= visitStart());
const workLeftOf = it => { if (!it.prepay || it.refunded) return false; const c = coveredUnits(it.at); return +it.unit ? !c[it.unit] : Object.keys(c).length < NU(); };
const workLeftAny = () => tsItems().some(it => it.mode === 'paid' && workLeftOf(it));
function checkSt() {
  const q = outbox().find(x => x.p === P && x.doc === 'check'), d = getDraft('check'), left = unitsLeft();
  const recs = checkRecs().filter(r => !r.wait), now_ = recs.filter(r => atMs(r.at) >= visitStart()).slice(-1)[0];
  if (q) return { k: q.hold ? 'hold' : 'wait', q: q, left: left };
  if (d && !d.queued) return { k: 'draft', left: left };
  if (now_) return { k: 'done', no: now_.no, units: now_.units, left: left };
  if (recs.length && !left.length && !workLeftAny()) return { k: 'done', no: recs.slice(-1)[0].no, left: left };
  return { k: 'todo', left: left };
}
const kaitoriNow = () => { const d = getDraft('kaitori'); return !!(d && !d.queued && d.x && d.x.mode) || outbox().some(x => x.p === P && x.doc === 'kaitori') || allRecs().some(x => x.doc === 'kaitori' && atMs(x.at) >= visitStart()); };
function stepName(s) {
  if (s === 'check' && NU() > 1) { const l = unitsLeft(); if (l.length) return STEPNAME.check + '(' + l.map(unitName).join('・') + ')'; }
  return STEPNAME[s];
}
// 残り(今日はここまでの時に言う)
function remain() {
  const r = [];
  unitsLeft().forEach(u => r.push(unitName(u) + 'の工事'));
  tsItems().filter(it => it.mode === 'agreed').forEach(it => r.push(tsShort(it.unit) + ' ' + yen(it.total) + '(お会計まだ)'));
  tsItems().filter(it => it.mode === 'paid' && workLeftOf(it)).forEach(it => r.push(tsShort(it.unit) + 'の作業(先にお預かりずみ)'));
  return uniq(r);
}
// 前回までに済んだ事(2回目からの訪問の頭)
function prevBox() {
  const vs = visitStart(), prev = (C.made || []).filter(m => atMs(m.at) && atMs(m.at) < vs && m.mode !== 'agreed' && m.mode !== 'none');
  if (!prev.length) return '';
  const li = [];
  prev.filter(m => m.doc === 'check').forEach(m => li.push((m.units && m.units.length ? m.units.map(unitName).join('・') + 'の' : '') + '工事・チェック表'));
  prev.filter(m => m.doc === 'juryo').forEach(() => li.push('受領書'));
  prev.filter(m => m.doc === 'tsuika').forEach(m => li.push(tsShort(m.unit) + ' ' + yen(m.amount) + (m.mode === 'cancel' ? ' 取りやめ' : m.refunded ? ' 返金ずみ' : ' 受け取りずみ' + (m.prepay ? '(先にお預かり)' : ''))));
  prev.filter(m => m.doc === 'kaitori').forEach(m => li.push('買取 ' + yen(m.amount)));
  prev.filter(m => m.doc === 'henkin').forEach(m => li.push('返金 ' + yen(m.amount)));
  const last = prev.slice().sort((a, b) => atMs(a.at) - atMs(b.at)).slice(-1)[0];
  return `<section class="prev-box"><h2>前回までに済んだ事(${esc(md(last.at))} ${esc(last.by || '')})</h2><ul>${li.map(x => `<li><span class="check" aria-hidden="true"></span><span>${esc(x)}</span></li>`).join('')}</ul></section>`;
}
// 2回目からの訪問: 今日やる事に出ていない書類への入り口
function laterLinks(ss) {
  if (!isLater() || !C.write) return '';
  const ds = C.docs || [], l = [];
  if (ds.indexOf('tsuika') >= 0 && ss.indexOf('tsuika') < 0) l.push('<button class="text-button" data-act="more">追加がさらに出た時はこちら</button>');
  if (ds.indexOf('kaitori') >= 0 && ss.indexOf('kaitori') < 0) l.push('<button class="text-button" data-act="ktopen">買取がある時はこちら</button>');
  return l.length ? `<div class="refund later-links">${l.join('')}</div>` : '';
}
const deferred = () => { const v = ls.get('gs_defer_' + P, null); return v && atMs(v.at) >= visitStart() ? v.ts || [] : []; };

// 送った記録(窓口の一覧と、この端末で送った物の新しい方)
function recOf(doc) {
  const made = (C.made || []).filter(x => x.doc === doc).slice(-1)[0], done = ls.get('gs_done_' + P, []).filter(x => x.doc === doc).slice(-1)[0];
  if (made && done) return atMs(done.at) >= atMs(made.at) ? done : made;
  return done || made || null;
}
function okRecs() { return ls.get('gs_okaikei_' + P, []); }
// 段の今: todo(まだ)・draft(書きかけ)・agreed(追加の同意ずみ)・ready(買取の入力ずみ)・wait(送信待ち)・hold(送れない)・none・cancel・done
function stOf(doc) {
  const q = outbox().find(x => x.p === P && x.doc === doc), d = getDraft(doc);
  if (doc === 'tsuika' && d && !d.queued && d.x && d.x.mode === 'paid') return d.x.stage === 'agreed' ? { k: 'agreed', amount: MONEY.tsuika.total(d.x) } : { k: 'draft' };
  if (doc === 'kaitori' && d && !d.queued && d.x && d.x.mode === 'buy') return d.x.stage === 'ready' && MONEY.kaitori.ready(d.x) ? { k: 'ready', amount: kaitoriTotalOf(d.x), n: d.x.units.length } : { k: 'draft' };
  if (q) return { k: q.hold ? 'hold' : 'wait', amount: q.amount, mode: q.mode, q: q };
  if (d && !d.x) return { k: 'draft' };
  if (d && d.x && doc !== 'tsuika' && doc !== 'kaitori') return { k: 'draft' };
  const r = recOf(doc);
  if (r) return { k: r.mode === 'none' ? 'none' : r.mode === 'cancel' ? 'cancel' : 'done', amount: r.amount, no: r.no, n: r.n };
  return { k: 'todo' };
}
const ANSWERED = ['agreed', 'ready', 'none', 'cancel', 'done', 'wait', 'hold'];
function okaikeiSt() {
  const ss = steps(), t = ss.indexOf('tsuika') >= 0 ? tsSt() : { k: 'none' }, k = ss.indexOf('kaitori') >= 0 ? stOf('kaitori') : { k: 'none' };
  if (!isDoneSt('tsuika', t) || ANSWERED.indexOf(k.k) < 0) return { k: 'locked' };
  const p = okParts(), od = getDraft('okaikei');
  if (p.t || p.k || (od && p.its.length)) return { k: od && od.stage === 'cust' ? 'draft' : 'open', p: p };
  const last = okRecs().filter(r => atMs(r.at) >= visitStart()).slice(-1)[0], later = p.later.reduce((a, it) => a + (+it.total || 0), 0);
  if (last || p.later.length) return { k: 'done', r: last || null, later: later };
  return { k: 'none' };
}
function stepSt(step) {
  if (step === 'okaikei') return okaikeiSt();
  if (step === 'owari') { const o = atMs(ls.get('gs_owari_' + P, '')); return o && !(C.made || []).concat(ls.get('gs_done_' + P, [])).some(x => atMs(x.at) > o) && !outbox().some(x => x.p === P) ? { k: 'done' } : { k: 'todo' }; }
  if (step === 'tsuika') return tsSt();
  if (step === 'check') return checkSt();
  return stOf(step);
}
const isDoneSt = (step, st) => step === 'tsuika' ? ['items', 'none', 'wait'].indexOf(st.k) >= 0 : step === 'kaitori' ? ANSWERED.indexOf(st.k) >= 0 : ['done', 'none', 'wait'].indexOf(st.k) >= 0;
function renderDocs() {
  view = 'docs'; cur = null;
  const ob = outbox().filter(x => x.p === P);
  let body = '';
  if (!C.write) body += `<div class="card"><p>${esc(C.why || 'この案件では書けません')}</p></div>`;
  else if (!C.docs.length) body += `<div class="card"><p>この案件で画面から書く書類は、まだありません。</p></div>`;
  if (!C.write || !C.docs.length) { app.innerHTML = `<div class="view">${head()}${body}${escapeHtmlBlock(inApp())}</div>`; return; }
  const ss = steps(), sts = ss.map(stepSt), done = ss.map((s, i) => isDoneSt(s, sts[i]));
  const nextI = done.indexOf(false), all = nextI < 0, later = isLater(), rem = remain();
  if (all && !ob.length && fresh && !rem.length) return renderFinish(ss, sts); // 端末が覚えていた古い中身では「全部終わり」を出さない(12/18 嵐さんの試しの前に、前の試しの「全部終わり」が出た)
  if (fresh && !(C.staff || []).length) body += `<div class="card warn"><p>この案件の「担当」が空です。先にNotionで担当に自分を入れてください。</p></div>`;
  body += personHtml() + prevBox();
  const nDone = done.filter(Boolean).length, rest = all && rem.length ? '(' + (unitsLeft().length ? unitsLeft().map(unitName).join('・') + 'の工事' : '残り') + 'は次の日)' : '';
  if (ss.length) body += `<div class="list-heading"><h2>今日やること${ss.length > 1 ? '(上から順に)' : ''}</h2><p class="progress">${nDone ? ss.length + 'つのうち' + nDone + 'つ終わり' + rest : ss.length + 'つ・まだ始めていません'}</p></div><ol class="steps">`
    + ss.map((s, i) => stepHtml(s, sts[i], i, i === nextI, i > nextI && !done[i] && !((s === 'tsuika' || s === 'kaitori') && sts[i].k === 'todo'))).join('') + `</ol>`;
  else body += `<div class="card"><p>今日書く書類はありません。</p></div>`;
  body += laterLinks(ss);
  if ((C.docs || []).indexOf('henkin') >= 0) body += `<div class="refund"><button class="text-button" data-act="open" data-doc="henkin">返金がある時はこちら</button></div>${stOf('henkin').k !== 'todo' ? `<p class="small muted">返金: ${esc(stLabel('henkin', stOf('henkin')))}</p>` : ''}`;
  if (!all && (rem.length || visitRecs().length)) body += `<div class="refund"><button class="text-button" data-act="nobi">今日はここまで(日延べ)</button></div>`;
  body += testResetHtml() + escapeHtmlBlock(inApp());
  app.innerHTML = `<div class="view">${head()}${body}</div>` + (all ? (ob.length ? foot('', 'この案件の送信待ちを送っています', false) : foot('nobi', '今日はここまで(日延べ)', true)) : homeFoot(ss[nextI], sts[nextI]));
  bindWho();
}
// 書く人(今日やること・全部終わった画面の両方に出す。別の人が直す時も名前が要る)
function personHtml() {
  const m = me(), names = uniq((C.staffList || []).concat(C.staff || [])), other = m.name && names.indexOf(m.name) < 0;
  if (m.name) needName = false;
  return `<section class="person-sec"><div class="person"><span>書く人:</span><select id="who" aria-label="書く人"><option value="">名前を選ぶ</option>${names.map(n => `<option ${m.name === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}<option value="__other" ${other ? 'selected' : ''}>その他(名前を書く)</option></select></div>
    ${needName ? '<p class="field-err" role="alert">先に、書く人の名前を選んでください</p>' : ''}<div class="field" id="whoOther" ${other ? '' : 'hidden'}><input id="whoName" placeholder="名前" value="${esc(other ? m.name : '')}"></div></section>`;
}
function bindWho() {
  const who = $('#who');
  // 端末の印と名前の組が前と違う時は、もう一度確かめる(設計_v3 2-2・場面123)
  const setMe = n => { const prev = ls.get('gs_me_last', ''); if (n && prev && prev !== n && !confirm('この端末では前に「' + prev + '」さんが書いていました。「' + n + '」さんで合っていますか')) { renderDocs(); return; } ls.set('gs_me', { name: n, at: Date.now() }); if (n) ls.set('gs_me_last', n); };
  if (who) who.onchange = () => { const o = who.value === '__other'; $('#whoOther').hidden = !o; if (!o) setMe(who.value); else $('#whoName').focus(); };
  const wn = $('#whoName'); if (wn) { wn.oninput = () => ls.set('gs_me', { name: wn.value.trim(), at: Date.now() }); wn.onchange = () => setMe(wn.value.trim()); }
}
function stLabel(step, st) {
  const a = st.amount != null && st.amount !== '' ? ' ' + yen(st.amount) : '';
  if (step === 'tsuika' && st.k === 'items') return st.its.map(it => (NU() > 1 ? tsShort(it.unit) + ' ' : '') + tsItemLabel(it)).join('・');
  if (step === 'tsuika' && st.k === 'go') return '前の日の同意を確かめてください';
  if (st.k === 'wait') return '送信待ち(電波が戻ると送ります)';
  if (st.k === 'hold') return '送れていません';
  if (st.k === 'draft') return '書きかけ';
  if (st.k === 'none') return step === 'okaikei' ? 'お金のやり取りなし' : 'なし';
  if (st.k === 'cancel') return '取りやめ(現金なし・カスタマーへ)';
  if (st.k === 'agreed') return '同意ずみ' + a;
  if (st.k === 'ready') return '入力ずみ ' + st.n + '台' + a;
  if (st.k === 'done') {
    if (step === 'okaikei') { const r = st.r, lt = st.later ? '・' + yen(st.later) + ' は次の日に' : ''; if (!r) return '今日はいただきません' + lt; return (r.net > 0 ? (r.T && r.K ? '差額 ' : '') + yen(r.net) + ' を受け取りました' : r.net < 0 ? (r.T && r.K ? '差額 ' : '') + yen(-r.net) + ' をお渡ししました' : '現金のやり取りなし') + lt; }
    if (step === 'owari') return 'メールを送りました';
    if (step === 'check' && st.left && st.left.length) return (st.units && st.units.length ? st.units.map(unitName).join('・') + ' ' : '') + '受け付けました・' + st.left.map(unitName).join('・') + 'は次の日';
    return '受け付けました' + (step === 'kaitori' && st.n ? ' ' + st.n + '台' : '') + a;
  }
  return '';
}
function stepHtml(s, st, i, isNext, future) {
  const cls = 'step' + (isNext ? ' current' : '') + (future ? ' future' : '');
  let h = `<li class="${cls}">${isNext ? '<span class="next">次はここ</span>' : ''}<h3 class="step-title"><span class="number">${i + 1}</span>${esc(stepName(s))}</h3>`;
  const fixBtn = s === 'okaikei' || s === 'owari' ? '' : `<button class="text-button change" data-act="open" data-doc="${s}">直す</button>`;
  if (s === 'tsuika' && st.k !== 'todo') return h + tsStepBody(st) + '</li>';
  if ((s === 'tsuika' || s === 'kaitori') && st.k === 'todo') {
    h += `<p class="step-hint">${esc(STEPHINT[s])}</p><div class="choices"><button class="choice" data-act="ans" data-doc="${s}" data-v="yes">ある</button><button class="choice" data-act="ans" data-doc="${s}" data-v="no">なし</button></div>`;
  } else if (s === 'okaikei' && (st.k === 'open' || st.k === 'draft')) {
    const p = st.p, waitWork = p.t;
    h += `<p class="step-hint">${waitWork ? '作業が終わってから(先にお預かりする時は、その時に)' : '買取の現金を渡す時に'}${p.k ? '・買取のご署名もここで' : ''}</p><p class="step-amount">${p.net > 0 ? (p.t && p.k ? '差額 ' : '') + yen(p.net) + ' を受け取る' : p.net < 0 ? (p.t && p.k ? '差額 ' : '') + yen(-p.net) + ' を渡す' : p.its.length && !p.t && !p.k ? '今日いただく物を選ぶ' : '現金のやり取りなし'}</p>`;
  } else if (st.k === 'todo' || st.k === 'locked') {
    h += `<p class="step-hint">${esc(STEPHINT[s])}</p>`;
  } else {
    const okish = ['done', 'none', 'cancel', 'agreed', 'ready'].indexOf(st.k) >= 0;
    h += `<div class="status-row"><p class="result ${okish ? '' : st.k === 'draft' ? 'todo' : 'wait'}">${okish ? '<span class="check" aria-hidden="true"></span>' : ''}<span>${esc(stLabel(s, st))}${st.no ? ` <small>${esc(st.no)}</small>` : ''}</span></p>${fixBtn}</div>`;
    if (s === 'kaitori' && st.k === 'ready') h += `<p class="calc-note">ご署名は③のお会計の時に(タッチペン)</p>`;
    if (s === 'okaikei' && st.k === 'done' && st.r && st.r.T && st.r.K) h += `<p class="calc-note money-n">${yen(st.r.T)} − ${yen(st.r.K)}</p>`;
    if (st.k === 'hold' && st.q) h += holdHtml(st.q);
  }
  return h + '</li>';
}
function homeFoot(s, st) {
  if (!s) return foot('', 'この案件の送信待ちを送っています', false);
  const n = CIRC[steps().indexOf(s)];
  if (s === 'tsuika') {
    if (st.k === 'todo') return foot('', n + ' の「ある」か「なし」を押すと、次へ進めます', false);
    if (st.k === 'go') return foot('', n + ' の「このまま進む」か「中身を直す」を押してください', false);
    if (st.k === 'hold') return foot('', n + ' の送れていない書類を見てください', false);
    return `<div class="foot"><button class="btn big" data-act="open" data-doc="tsuika">追加費用の続きを書く</button></div>`;
  }
  if (s === 'kaitori') {
    if (st.k === 'todo') return foot('', n + ' の「ある」か「なし」を押すと、次へ進めます', false);
    return `<div class="foot"><button class="btn big" data-act="open" data-doc="${s}">${esc(STEPNAME[s])}の続きを書く</button></div>`;
  }
  if (s === 'okaikei') { if (st.k === 'locked') return foot('', '①② が終わると、お会計に進めます', false); return foot('okaikei', st.k === 'draft' ? 'お会計の続き' : st.p.t ? '作業が終わった: お会計へ' : 'お会計へ', true); }
  if (s === 'owari') return foot('owari', 'これで終わる(メールを送る)', true);
  if (st.k === 'hold') return foot('', n + ' の送れていない書類を見てください', false);
  return `<div class="foot"><button class="btn big" data-act="open" data-doc="${s}">${esc(stepName(s))}を${st.k === 'draft' ? '続けて書く' : '書く'}</button></div>`;
}
// 試しの行だけ: 最初からやり直す(窓口の試しの書類を片付け、この端末の覚えも消す)
const testResetHtml = () => C.testCase ? '<div class="refund"><button class="text-button" data-act="testreset">試しを最初からやり直す</button></div>' : '';
async function doTestReset() {
  if (!confirm('試しの書類を片付けて、①からやり直しますか(お客様には何も届きません)')) return;
  if (!navigator.onLine) { toast('電波のある所で押してください'); return; }
  let r; try { r = await call({ a: 'testreset', p: P, k: K }, 60000); } catch (e) { toast('窓口に届きません。もう一度押してください'); return; }
  if (!r || !r.ok) { toast((r && r.error) || 'やり直せませんでした'); return; }
  try { Object.keys(localStorage).filter(k => k.indexOf(P) >= 0 && k !== 'gs_me' && k !== 'gs_me_last').forEach(k => localStorage.removeItem(k)); const ob = outbox().filter(x => x.p !== P); setOut(ob); } catch (e) {}
  location.reload();
}
function renderFinish(ss, sts) {
  const mail = ss.some((s, i) => ['check', 'juryo', 'mitsumori', 'owari'].indexOf(s) >= 0 && sts[i].k === 'done') || (!ss.length && (C.made || []).length);
  app.innerHTML = `<div class="view"><header class="finish-hero"><span class="check finish-check" aria-hidden="true"></span><h2>書類は全部終わりました</h2><p>${mail ? 'お客様へメールを送りました' : '記録しました'}</p></header>
    <div style="margin-top:20px">${head()}${personHtml()}</div>${prevBox()}<ol class="finish-results">${ss.map((s, i) => `<li>${s === 'okaikei' || s === 'owari' || s === 'tsuika' ? '<div class="finish-edit">' : `<button class="finish-edit" data-act="open" data-doc="${s}">`}<span class="number">${i + 1}</span><span>${esc(stepName(s))}</span><span class="finish-value">${esc(stLabel(s, sts[i]))}</span><span class="check" aria-hidden="true"></span>${s === 'okaikei' || s === 'owari' || s === 'tsuika' ? '</div>' : '</button>'}</li>`).join('')}</ol>
    ${laterLinks(ss)}${(C.docs || []).indexOf('henkin') >= 0 ? `<div class="refund"><button class="text-button" data-act="open" data-doc="henkin">返金がある時はこちら</button></div>` : ''}
    <p class="small muted">送ったメールが届かない時は、お客様に迷惑メールのフォルダも見てもらってください。${ss.length ? '直す時は、上の行を押します。' : ''}</p>${testResetHtml()}${escapeHtmlBlock(inApp())}</div>
    <div class="foot"><a class="btn big" href="https://www.notion.so/${esc(P)}">Notionに戻って「完了」を押す</a></div>`;
  bindWho();
}
function holdHtml(x) {
  if (x.hold === 'already') return `<div class="card warn"><p>${esc(x.msg)}</p><div class="btns"><button class="btn" data-act="fix" data-t="${x.t}">訂正として送る</button><button class="btn ghost" data-act="drop" data-t="${x.t}">送らずに消す</button></div></div>`;
  return `<div class="card warn"><p>送れませんでした: ${esc(x.msg)}</p><p class="small muted">総括に知らせてください。この書類は消さずに残っています。</p><div class="btns"><button class="btn" data-act="again" data-t="${x.t}">もう一度送る</button></div></div>`;
}
const uniq = a => a.filter((x, i) => x && a.indexOf(x) === i);

function openDoc(doc, preset) {
  preset = preset || {};
  if (!me().name) { needName = true; renderDocs(); const w = $('#who'); if (w) { w.scrollIntoView({ block: 'center' }); w.focus(); } return; } // 知らせを欄に重ねず、名前の所に出す
  if (doc !== 'tsuika' && outbox().some(x => x.p === P && x.doc === doc)) { toast('この書類は送信待ちです。電波が戻ると送ります'); return; }
  const others = outbox().filter(x => x.p !== P);
  if (others.length && !confirm('ほかの案件(' + others.map(x => x.label).join('・') + ')の送信待ちが残っています。このまま書きますか')) return;
  // 追加: 1つの案件に何枚もある(台ごと・もう1つ追加する)。書きかけは1つだけ。もうある時は2つ目(訂正ではない)、「なし」だけの時は訂正
  if (doc === 'tsuika') {
    let d = getDraft('tsuika'); if (d && d.queued) d = null;
    if (!d) { d = newDraft('tsuika'); if (tsItems().length) d.more = true; else if (allRecs().some(x => x.doc === 'tsuika') || outbox().some(x => x.p === P && x.doc === 'tsuika')) d.fix = true; }
    if ((preset.mode || d.more) && !d.x.mode) d.x.mode = preset.mode || 'paid';
    if (!d.email && C.email) d.email = C.email;
    cur = d; saveDraft(doc, d); view = doc; render(); window.scrollTo(0, 0); return;
  }
  // 先払いのあと取りやめ(E6): 返金証明書に元の領収書の番号と額を入れておく
  if (doc === 'henkin' && preset.refund) {
    const it = preset.refund; let d = getDraft('henkin'); if (!d || d.queued) d = newDraft('henkin');
    if ((C.made || []).concat(ls.get('gs_done_' + P, [])).some(x => x.doc === 'henkin')) d.fix = true;
    Object.assign(d.x, { reason: 'その他', memo: tsShort(it.unit) + 'の取りやめ(元の領収書 ' + (it.no || '') + ')', amount: String(it.total), refundOf: it.no || '' });
    if (!d.email && C.email) d.email = C.email;
    cur = d; saveDraft(doc, d); view = doc; render(); window.scrollTo(0, 0); return;
  }
  const sent = (C.made || []).filter(x => x.doc === doc).concat(ls.get('gs_done_' + P, []).filter(x => x.doc === doc));
  let d = getDraft(doc);
  if (!d && doc === 'check' && unitsLeft().length) { d = newDraft(doc); d.more = true; d.units = unitsLeft(); } // 残りの台のチェック表(日延べ・訂正ではない2枚目)
  if (!d && sent.length && preset.mode && sent.every(x => x.mode === 'none')) { d = newDraft(doc); d.fix = true; } // 前は「なし」だった買取を「あり」に
  if (!d) {
    if (sent.length && !confirm('この案件には、もう' + DOCNAME[doc] + 'があります(' + uniq(sent.map(x => x.no)).join('・') + ')。訂正として作り直しますか')) return;
    d = newDraft(doc); if (sent.length) d.fix = true;
  }
  if (preset.mode && d.x && !d.x.mode) d.x.mode = preset.mode;
  if (doc === 'check' && NU() > 1 && !d.units) d.units = (unitsLeft().length ? unitsLeft() : allUnits()).slice();
  if (!d.email && C.email) d.email = C.email;
  cur = d; saveDraft(doc, d); view = doc; render(); window.scrollTo(0, 0);
}

// チェック表
function renderCheck() {
  const d = cur;
  const items = C.items.map((t, i) => {
    const it = d.items[i];
    return `<div class="item ${it.ok === true ? 'on' : it.ok === false ? 'off' : ''}"><div class="item-t"><span class="num">${i + 1}</span><span>${esc(t)}</span></div>
      <div class="seg"><button data-act="ok" data-i="${i}" class="${it.ok === true ? 'sel' : ''}">確認した</button><button data-act="ng" data-i="${i}" class="${it.ok === false ? 'sel' : ''}">できなかった</button></div>
      ${it.ok === false ? `<input class="why" data-i="${i}" placeholder="できなかった理由(必ず)" value="${esc(it.why)}">` : ''}</div>`;
  }).join('');
  const left = d.items.filter(x => x.ok === null || (x.ok === false && !x.why.trim())).length;
  // 今日済んだ台(2台以上の案件・日延べ): 残っている台から選ぶ。全部でない時は、残りの台で次の日にもう1枚
  const cand = unitsLeft().length ? unitsLeft() : allUnits(), unitsOk = NU() <= 1 || (d.units || []).length > 0;
  const unitHtml = NU() > 1 ? `<section class="sec"><h2 class="h2">今日済んだ台</h2><div class="chips">${cand.map(u => `<button data-act="cku" data-u="${u}" class="${(d.units || []).indexOf(u) >= 0 ? 'sel' : ''}">${unitName(u)}</button>`).join('')}</div>${(d.units || []).length && unitsAfter(d.units).length ? `<p class="small muted">${esc(unitsAfter(d.units).map(unitName).join('・'))}は、次の日にもう1枚書きます。</p>` : ''}</section>` : '';
  app.innerHTML = `<div class="view">${head()}${topBar(d)}
    <h1 class="title">作業完了チェック表</h1><p class="muted small">10項目を1つずつ押してください。できなかった項目は理由を書きます。</p>
    ${unitHtml}<div class="items">${items}</div>
    <section class="sec"><h2 class="h2">連絡事項・特記事項(あれば)</h2><textarea id="note" rows="3" placeholder="例 室外機の台は前の物を使いました">${esc(d.note)}</textarea></section>
    ${foot('tocust', !left ? 'お客様に見せる画面へ' : !unitsOk ? '今日済んだ台を選んでください' : 'あと ' + left + '項目(全部押すと次へ進めます)', !left && unitsOk)}</div>`;
  $('#note').oninput = e => { d.note = e.target.value; clearSign(d); saveDraft('check', d); };
  document.querySelectorAll('input.why').forEach(el => { el.oninput = e => { d.items[+el.dataset.i].why = e.target.value; clearSign(d); saveDraft('check', d); refreshFoot(); }; });
}
// 受領書
function renderJuryo() {
  const d = cur;
  const rows = d.models.map((m, i) => `<div class="item"><div class="item-t"><span>${esc(m.maker)} ${esc(m.model) || '(型番を入れる)'}</span></div>
    ${m.model ? '' : `<input class="mdl" data-i="${i}" data-k="model" placeholder="型番" value="${esc(m.model)}"><input class="mdl" data-i="${i}" data-k="maker" placeholder="メーカー" value="${esc(m.maker)}">`}
    <div class="qty"><span class="muted small">数</span><button data-act="qm" data-i="${i}">−</button><b>${m.qty}</b><button data-act="qp" data-i="${i}">＋</button><span class="muted small">注文は ${m.orig}</span></div>
    ${m.qty !== m.orig ? `<input class="why" data-i="${i}" placeholder="数がちがう理由(必ず)" value="${esc(m.why)}">` : ''}</div>`).join('');
  const left = d.models.filter(m => (m.qty !== m.orig && !m.why.trim()) || !m.model.trim()).length;
  app.innerHTML = `<div class="view">${head()}${topBar(d)}
    <h1 class="title">受領書</h1><p class="muted small">お届けした商品と数を確かめます。数がちがう時だけ直して、理由を書きます。</p>
    <div class="items">${rows}</div>
    ${foot('tocust', left ? '数を直した行に理由を書いてください' : 'お客様に見せる画面へ', !left)}</div>`;
  document.querySelectorAll('input.why').forEach(el => { el.oninput = e => { d.models[+el.dataset.i].why = e.target.value; clearSign(d); saveDraft('juryo', d); refreshFoot(); }; });
  document.querySelectorAll('input.mdl').forEach(el => { el.oninput = e => { d.models[+el.dataset.i][el.dataset.k] = e.target.value; saveDraft('juryo', d); refreshFoot(); }; });
}
// 署名のあとに中身を変えたら、署名はやり直し(増えても減っても)
function clearSign(d) { if (d.sign || d.strokes.length) { d.sign = ''; d.strokes = []; d.signedAt = ''; d.signAspect = 0; toast('中身を変えたので、署名はもう一度もらってください'); } }

// お客様に見せる画面
function renderCust() {
  const d = cur, doc = d.doc;
  const sum = doc === 'check'
    ? `<ul class="sum">${C.items.map((t, i) => `<li class="${d.items[i].ok ? '' : 'ng'}"><span>${d.items[i].ok ? '✓' : '—'}</span>${esc(t)}${d.items[i].ok ? '' : `<em>できなかった理由: ${esc(d.items[i].why)}</em>`}</li>`).join('')}</ul>${d.note ? `<div class="note"><b>連絡事項</b><p>${esc(d.note)}</p></div>` : ''}`
    : `<ul class="sum">${d.models.map(m => `<li><span>${m.qty}台</span>${esc(m.maker)} ${esc(m.model)}${m.qty !== m.orig ? `<em>注文は${m.orig}台・${esc(m.why)}</em>` : ''}</li>`).join('')}</ul><p>下記の商品を確かに受領しました。</p>`;
  const noSign = d.signer === '不在' || d.signer === '署名なし';
  const ready = d.signer && (noSign ? (d.signerWhy || '').trim() : d.sign) && (d.signer !== 'その他' || (d.signerName || '').trim()) && (d.noMail || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email || ''));
  app.innerHTML = `<div class="view cust"><div class="bar-top"><button class="link" data-act="edit">‹ 施工者の画面に戻る</button></div>
    <h1 class="title big">${doc === 'check' ? '作業完了のご確認' : '受領書'}</h1>${doc === 'check' && d.units && unitsAfter(d.units).length ? `<p>今回の工事: ${esc(d.units.map(unitName).join('・'))}(${esc(unitsAfter(d.units).map(unitName).join('・'))}は後日お伺いいたします)</p>` : ''}
    <div class="cust-head"><div>${esc(C.no ? 'ご注文 #' + C.no : '')}</div><div>${esc(C.name ? C.name + ' 様' : '')}</div><div>${esc((C.models || []).map(m => m.maker + ' ' + m.model + (m.qty > 1 ? ' ×' + m.qty : '')).join(' / '))}</div></div>
    ${sum}
    ${doc === 'check' ? '<p class="agree">上記内容を確認し、工事完了を確認しました。</p>' : ''}
    <section class="sec"><h2 class="h2">控えのPDFのお送り先</h2>
      ${d.noMail ? `<p>メールなし(後日、郵送にてお届けいたします)</p><button class="link" data-act="mailyes">メールで受け取る</button>`
      : `<div class="mail">${d.editMail || !d.email ? `<input id="mail" type="email" inputmode="email" autocomplete="off" placeholder="メールアドレス" value="${esc(d.email)}">` : `<b>${esc(d.email)}</b><button class="link" data-act="mailedit">直す</button>`}</div>
         <p class="small muted">お間違いがないか、ご確認をお願いいたします。</p>${d.email ? '' : '<button class="link" data-act="nomail">メールアドレスをお持ちでない方</button>'}`}
    </section>
    <section class="sec"><h2 class="h2">ご署名いただく方</h2><div class="chips">${['ご本人(ご注文の方)', 'ご家族', 'お住まいの方(入居者)', 'その他'].map(s => `<button data-act="signer" data-v="${s}" class="${d.signer === s ? 'sel' : ''}">${s}</button>`).join('')}</div>
      ${d.signer === 'その他' ? `<input id="sname" placeholder="ご関係(例 ご親戚・管理会社の方)" value="${esc(d.signerName || '')}">` : ''}
      <p class="small muted">賃貸で、管理会社・オーナーの方がご注文の場合は、お立ち会いの「お住まいの方」にご署名をお願いいたします。控えのPDFは、ご注文の方のメールアドレスへお送りいたします。</p>
      ${noSign ? `<div class="card warn"><p>${esc(d.signer)}: <input id="swhy" placeholder="理由(必ず)" value="${esc(d.signerWhy || '')}"></p><button class="link" data-act="signer" data-v="">署名をもらう</button></div>` : ''}
      ${!noSign && d.signer ? `<button class="signbox" data-act="sign">${d.sign ? `<img alt="ご署名" src="${d.sign}">` : '<span>こちらを押して、ご署名をお願いいたします</span>'}</button>${d.sign ? '<button class="link" data-act="sign">書き直す</button>' : ''}` : ''}
      ${noSign ? '' : `<button class="link small" data-act="nosignmenu">署名をもらえない時</button>${d.noSignMenu ? `<div class="card"><div class="chips"><button data-act="nosign" data-v="不在">お客様が不在(鍵を預かった等)</button><button data-act="nosign" data-v="署名なし">お客様が署名を断った</button></div></div>` : ''}`}
    </section>
    ${foot('submit', ready ? '確認して送る' : !d.signer ? 'ご署名いただく方をお選びいただけますと幸いです' : 'ご署名をお願いいたします', ready)}</div>`;
  const ml = $('#mail'); if (ml) ml.oninput = () => { d.email = ml.value.trim(); d.emailEdited = d.email !== (C.email || ''); saveDraft(doc, d); refreshFoot(); }, ml.onblur = () => { d.editMail = false; saveDraft(doc, d); render(); };
  const sn = $('#sname'); if (sn) sn.oninput = () => { d.signerName = sn.value; saveDraft(doc, d); refreshFoot(); };
  const sw = $('#swhy'); if (sw) sw.oninput = () => { d.signerWhy = sw.value; saveDraft(doc, d); refreshFoot(); };
}

// ───── 署名の枠(全画面・横向きでも書ける) ─────
function signPad() {
  const d = cur, sh = $('#sheet');
  sh.hidden = false; document.body.classList.add('lock');
  sh.innerHTML = `<div class="pad"><div class="pad-top"><span>点線の枠の中にご署名ください。スマホを横向きにすると、枠が広くなります</span></div><canvas id="cv"></canvas><div class="pad-bot"><button class="btn ghost" data-pad="clear">消す</button><button class="btn ghost" data-pad="cancel">やめる</button><button class="btn" data-pad="ok">決定</button></div></div>`;
  const cv = $('#cv'), ctx = cv.getContext('2d');
  let strokes = (d.strokes || []).map(s => s.slice()), line = null, ratio = 1;
  // 書く枠の形: 縦持ちは 横1.5:縦1(高さを取る)、横持ちは 2.5:1。書き始めたら形は変えない(12/16 縦持ちで枠が細く、線が切れた)
  let A = d.signAspect || 2.5;
  function size() { const r = cv.getBoundingClientRect(); ratio = Math.min(window.devicePixelRatio || 1, 2); cv.width = r.width * ratio; cv.height = r.height * ratio; if (!strokes.length) A = window.innerWidth < window.innerHeight ? 1.5 : 2.5; draw(); } // 画面の向きで決める(枠の大きさはまだ決まっていない事がある)
  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.lineWidth = 2.6 * ratio; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
    const W = cv.width, H = cv.height, s = Math.min(W, H * A) * 0.96;
    // 書ける所(横A:縦1)をはっきり見せる。外は薄い灰色にし、濃い点線の枠と「この枠の中に」を出す(12/16 嵐さん「枠が限られてるならわかりやすく」)
    const bx = (W - s) / 2, by = (H - s / A) / 2, bw = s, bh = s / A;
    ctx.fillStyle = '#eef1f5'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#fff'; ctx.fillRect(bx, by, bw, bh);
    ctx.save(); ctx.setLineDash([10 * ratio, 6 * ratio]); ctx.lineWidth = 2 * ratio; ctx.strokeStyle = '#5a6676'; ctx.strokeRect(bx + ratio, by + ratio, bw - 2 * ratio, bh - 2 * ratio); ctx.restore();
    if (!strokes.length) { ctx.fillStyle = '#8a95a3'; ctx.font = (16 * ratio) + 'px -apple-system, "Hiragino Sans", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('この枠の中にご署名ください', W / 2, by + bh / 2); }
    ctx.lineWidth = 2.6 * ratio; ctx.strokeStyle = '#111';
    for (const st of strokes) { ctx.beginPath(); st.forEach((p, i) => { const x = p[0] * bw + bx, y = p[1] * bh + by; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); if (st.length === 1) ctx.lineTo(st[0][0] * bw + bx + .1, st[0][1] * bh + by); ctx.stroke(); }
  }
  // 点は 横A:縦1 の箱に合わせて 0〜1 で持つ(向きを変えても同じ形)
  function pt(e) { const r = cv.getBoundingClientRect(), W = r.width, H = r.height, s = Math.min(W, H * A) * 0.96; return [Math.max(0, Math.min(1, (e.clientX - r.left - (W - s) / 2) / s)), Math.max(0, Math.min(1, (e.clientY - r.top - (H - s / A) / 2) / (s / A)))].map(v => Math.round(v * 1000) / 1000); }
  cv.onpointerdown = e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); line = [pt(e)]; strokes.push(line); draw(); markStart(); d.ptypes = uniq((d.ptypes || []).concat([e.pointerType || ''])); };
  cv.onpointermove = e => { if (!line) return; e.preventDefault(); line.push(pt(e)); draw(); };
  cv.onpointerup = cv.onpointercancel = () => { line = null; };
  window.addEventListener('resize', size); setTimeout(size, 30);
  sh.onclick = e => {
    const a = e.target.dataset.pad; if (!a) return;
    if (a === 'clear') { strokes = []; d.signAspect = 0; size(); return; }
    window.removeEventListener('resize', size);
    if (a === 'ok') {
      const n = strokes.reduce((s, x) => s + x.length, 0);
      if (n < 8) { toast('ご署名が短すぎます'); window.addEventListener('resize', size); return; }
      d.strokes = strokes; d.signAspect = A; d.sign = toPng(strokes, A); d.signedAt = new Date().toISOString(); saveDraft(d.doc, d);
    }
    sh.hidden = true; sh.innerHTML = ''; document.body.classList.remove('lock'); render();
  };
}
function toPng(strokes, A) {
  const W = 900, H = Math.round(900 / (A || 2.5)), c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.lineWidth = 5; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#111';
  for (const st of strokes) { x.beginPath(); st.forEach((p, i) => i ? x.lineTo(p[0] * W, p[1] * H) : x.moveTo(p[0] * W, p[1] * H)); if (st.length === 1) x.lineTo(st[0][0] * W + .5, st[0][1] * H); x.stroke(); }
  return c.toDataURL('image/png');
}
// 署名を書き始めた印(電波がある時だけ・1回)。本体が届かない物を見張りが拾う
function markStart() {
  const d = cur; if (!d || d.marked || !navigator.onLine) return;
  d.marked = true; saveDraft(d.doc, d);
  const kt = d.doc === 'okaikei' ? getDraft('kaitori') : null; // お会計の署名は買取の書類の物
  call({ a: 'mark', p: P, k: K, t: kt ? kt.t : d.t, doc: kt ? 'kaitori' : d.doc, no: C.no, staff: me().name, dev: dev, at: new Date().toISOString() }, 10000).catch(() => { d.marked = false; saveDraft(d.doc, d); });
}

// ───── お金の書類(追加・返金・買取・見積もり・12/16〜) ─────
// 入れる欄は data-bind="x.seller.name" のように下書きの場所を書くだけ。押すたびに端末に残す
const yen = n => '¥' + Math.round(+n || 0).toLocaleString('ja-JP');
const num = v => v === '' || v == null || isNaN(+v) ? '' : Math.round(+v);
function getPath(o, p) { return p.split('.').reduce((a, k) => a == null ? a : a[k], o); }
function setPath(o, p, v) { const ks = p.split('.'), last = ks.pop(); const t = ks.reduce((a, k) => a[k], o); t[last] = v; }
function bindVal(el) { if (el.type === 'checkbox') return el.checked; if (el.dataset.num !== undefined) return num(el.value); return el.value; }
document.addEventListener('input', e => { const el = e.target; if (!el.dataset || !el.dataset.bind || !cur) return; setPath(cur, el.dataset.bind, bindVal(el)); afterChange(el); saveDraft(cur.doc, cur); refreshFoot(); });
document.addEventListener('change', e => { const el = e.target; if (!el.dataset || !el.dataset.bind || !cur) return; setPath(cur, el.dataset.bind, bindVal(el)); afterChange(el); saveDraft(cur.doc, cur); if (el.dataset.re !== undefined || el.type === 'checkbox' || el.tagName === 'SELECT') render(); });
// 署名のあとに中身(金額・品目)を変えたら署名はやり直し
function afterChange(el) { if (cur && cur.x && el.dataset.keep === undefined && (cur.sign || (cur.strokes || []).length)) { clearSign(cur); if (cur.x.stage && cur.x.stage !== 'edit') cur.x.stage = 'edit'; cur.x.agreedAt = ''; } }
// 欄の名前は欄の上に出す(入れた後も、何の数字か分かるように)。o.ex は薄い字の例
const inp = (bind, val, o) => { o = o || {}; const f = `<input ${o.type ? `type="${o.type}"` : ''} ${o.numeric ? 'inputmode="numeric" data-num' : ''} data-bind="${bind}" ${o.re ? 'data-re' : ''} ${o.keep ? 'data-keep' : ''} placeholder="${esc(o.ex || '')}" value="${esc(val == null ? '' : val)}" ${o.attr || ''}>`; return o.ph ? `<label class="fld"><span class="fl">${esc(o.ph)}</span>${f}</label>` : f; };
const chk = (bind, val, label, o) => `<label class="ck"><input type="checkbox" data-bind="${bind}" ${(o && o.keep) ? 'data-keep' : ''} ${val ? 'checked' : ''}><span>${label}</span></label>`;
const sel = (bind, val, list, ph) => `<label class="fld"><span class="fl">${esc(ph || '')}</span><select data-bind="${bind}"><option value="">選ぶ</option>${list.map(v => `<option ${v === val ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
const topBar = d => `<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button><span class="muted small">${d.fix ? '訂正版' : ''}</span></div>`;
// 押せないボタンは出さない(台帳118・12/18 総括): 進めない時は、ボタンの代わりに何をすれば進めるかを文で出す
const foot = (act, label, ok) => ok ? `<div class="foot"><button class="btn big" data-act="${act}">${esc(label)}</button></div>` : `<div class="foot"><p class="foot-note" role="status">${esc(label)}</p></div>`;

// 料金表の行(追加・見積もりで使う)
const priceOf = id => (C.prices || []).find(x => x.id === id);
function lineAmount(l) { if (l.kind === 'free') return l.amount === '' ? null : +l.amount; const it = priceOf(l.id); const u = it && it.price != null ? it.price : (l.unitPrice === '' || l.unitPrice == null ? null : +l.unitPrice); return u == null ? null : u * (+l.qty || 1); }
const linesTotal = ls_ => ls_.reduce((t, l) => t + (lineAmount(l) || 0), 0);
// 注文でもう払ってある追加(Notionの「注文追加」)と同じ品目か
function isDup(l) { const it = priceOf(l.id); if (!it || !C.orderAdd) return false; return C.orderAdd.indexOf(it.name) >= 0; }
function lineErr(l, blankOk) {
  if (l.kind === 'free') { if (!l.name) return '名前'; if (!l.why) return '理由'; if (l.amount === '' && !blankOk) return '金額'; return ''; }
  const it = priceOf(l.id); if (!it) return '品目';
  if (it.price == null) { if (l.unitPrice === '' && !blankOk) return '金額'; if (!l.why) return '理由'; }
  if (l.dup && !l.why) return '理由';
  return '';
}
function linesHtml(base, lines, blankOk) {
  return lines.map((l, i) => {
    const it = l.kind === 'free' ? null : priceOf(l.id), a = lineAmount(l), b = base + '.' + i, err = lineErr(l, blankOk);
    if (l.kind === 'free') return `<div class="item ${err ? 'need' : ''}"><div class="item-t"><span class="tag">料金表に無い</span><button class="link small del" data-act="ldel" data-b="${base}" data-i="${i}">消す</button></div>
      ${inp(b + '.name', l.name, { ph: '何をしたか(例 室外機の金具)' })}${inp(b + '.amount', l.amount, { numeric: 1, ph: blankOk ? '金額(わからない時は空=カスタマーが入れる)' : '受け取る金額(税込)' })}${inp(b + '.why', l.why, { ph: '理由(必ず)' })}
      ${blankOk ? '' : `<label class="photo">${l.photo ? `<img src="${l.photo}" alt="">` : '<span>写真を1枚撮る</span>'}<input type="file" accept="image/*" capture="environment" data-photo="${b}.photo"></label>`}</div>`;
    return `<div class="item ${err ? 'need' : ''}"><div class="item-t"><span>${esc(it ? it.name : '(料金表から消えた品目)')}</span><button class="link small del" data-act="ldel" data-b="${base}" data-i="${i}">消す</button></div>
      <div class="qty"><span class="muted small">${esc(it && it.unit || '')}</span><button data-act="lq" data-b="${b}" data-d="-1">−</button><b>${l.qty}</b><button data-act="lq" data-b="${b}" data-d="1">＋</button><span class="amt">${a == null ? '' : yen(a)}</span></div>
      ${it && it.price == null ? inp(b + '.unitPrice', l.unitPrice, { numeric: 1, re: 1, ph: blankOk ? '1つの金額(わからない時は空)' : '1つの金額(税込・現場で決める)' }) + inp(b + '.why', l.why, { ph: '金額の理由(必ず)' }) : ''}
      ${l.dup ? `<p class="field-err">注文でもう払ってある品目です。それでも要る時だけ理由を書きます</p>${inp(b + '.why', l.why, { ph: '要る理由(必ず)' })}` : ''}
      ${it && it.memo && !/自由入力|別の金額/.test(it.memo) ? `<p class="small muted">${esc(it.memo)}</p>` : ''}</div>`;
  }).join('') + `<div class="btns"><button class="btn ghost" data-act="pick" data-b="${base}">料金表から足す</button><button class="btn ghost" data-act="lfree" data-b="${base}">料金表に無い物</button></div>`;
}
// 料金表から選ぶ(よく使う順・言葉で探す)
let pickBase = '', pickQ = '';
// 言葉で探す時は、空白・中黒・全角半角・ひらがなとカタカナの違いを見ない(12/18 嵐さん「配管延長で出てこない・スペース入れないといけない」)
const pickNorm = t => String(t || '').normalize('NFKC').replace(/[\s　・･]/g, '').replace(/[ぁ-ゖ]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60)).toLowerCase();
function picker() {
  // ⛔ 打つたびに欄ごと作り直すと、日本語の変換の途中が壊れる(12/16 嵐さんのiPhoneで「コンセント」が「んんこ」になった)。欄は1回だけ作り、一覧だけを入れ替える
  // 押しても閉じない(12/18 嵐さん「一個項目押すとまた戻ってがめんどくさい」)。続けて足し、「足し終わった」で閉じる。同じ品目をもう一度押すと数が増える
  const sh = $('#sheet'); sh.hidden = false; document.body.classList.add('lock');
  sh.innerHTML = `<div class="pick"><div class="pick-top"><input id="pq" type="search" enterkeyhint="search" autocomplete="off" placeholder="言葉で探す(例 配管延長・カバー)" value="${esc(pickQ)}"><button class="btn" data-pk="close" id="pkdone">閉じる</button></div><div class="pick-list" id="plist"></div></div>`;
  const counts = () => { const c = {}; (getPath(cur, pickBase) || []).forEach(l => { if (l.kind !== 'free') c[l.id] = (c[l.id] || 0) + (+l.qty || 1); }); return c; };
  const list = () => {
    const toks = pickQ.split(/[\s　]+/).map(pickNorm).filter(Boolean), cn = counts();
    const xs = (C.prices || []).filter(x => { const h = pickNorm(x.name + x.cat); return toks.every(t => h.indexOf(t) >= 0); });
    $('#plist').innerHTML = xs.map(x => `<button class="row" data-pk="add" data-id="${x.id}"><span>${esc(x.name)}<small>${esc(x.cat)}${cn[x.id] ? `<b class="added"> 足しました ×${cn[x.id]}</b>` : ''}</small></span><span class="st">${x.price == null ? '現場で決める' : yen(x.price) + ' / ' + esc(x.unit)}</span></button>`).join('') || '<p class="muted">見つかりません。「料金表に無い物」で足してください</p>';
    const n = Object.keys(cn).reduce((t, k) => t + cn[k], 0); $('#pkdone').textContent = n ? '足し終わった' : '閉じる';
  };
  const pq = $('#pq'); let composing = false;
  pq.addEventListener('compositionstart', () => { composing = true; });
  pq.addEventListener('compositionend', () => { composing = false; pickQ = pq.value; list(); });
  pq.addEventListener('input', e => { if (composing || e.isComposing) return; pickQ = pq.value; list(); });
  list();
  sh.onclick = e => {
    const b = e.target.closest('[data-pk]'); if (!b) return;
    if (b.dataset.pk === 'add') {
      const arr = getPath(cur, pickBase), it = priceOf(b.dataset.id), same = arr.find(l => l.kind !== 'free' && l.id === b.dataset.id && (!it || it.price != null));
      if (same) same.qty = Math.min(99, (+same.qty || 1) + 1);
      else { const l = { kind: 'list', id: b.dataset.id, qty: 1, unitPrice: '', why: '' }; l.dup = isDup(l); arr.push(l); }
      clearSignIfAny(); saveDraft(cur.doc, cur); list(); return;
    }
    closeSheet(); render();
  };
}
function closeSheet() { const sh = $('#sheet'); sh.hidden = true; sh.innerHTML = ''; sh.onclick = null; document.body.classList.remove('lock'); }
function clearSignIfAny() { if (cur.sign || (cur.strokes || []).length) { clearSign(cur); if (cur.x.stage) cur.x.stage = 'edit'; cur.x.agreedAt = ''; } }
// 写真(型番ラベル・料金表に無い物): 長い辺1280まで小さくしてJPEGに
document.addEventListener('change', e => {
  const el = e.target; if (!el.dataset || !el.dataset.photo || !el.files || !el.files[0] || !cur) return;
  const f = el.files[0], img = new Image(), url = URL.createObjectURL(f);
  img.onload = () => { const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); setPath(cur, el.dataset.photo, c.toDataURL('image/jpeg', 0.72)); if (!saveDraft(cur.doc, cur)) toast('スマホの空きが足りません'); render(); };
  img.onerror = () => toast('写真を読めませんでした。もう一度撮ってください');
  img.src = url;
});

// お客様に見せる画面の共通の部品: メール・署名
function custMail(d) {
  return `<section class="sec"><h2 class="h2">控えのPDFのお送り先</h2>
    <div class="mail">${d.editMail || !d.email ? `<input id="mail" type="email" inputmode="email" autocomplete="off" placeholder="メールアドレス" value="${esc(d.email)}">` : `<b>${esc(d.email)}</b><button class="link" data-act="mailedit">直す</button>`}</div>
    <p class="small muted">お間違いがないか、ご確認をお願いいたします。</p></section>`;
}
function bindMail(d) { const ml = $('#mail'); if (ml) { ml.oninput = () => { d.email = ml.value.trim(); d.emailEdited = d.email !== (C.email || ''); saveDraft(d.doc, d); refreshFoot(); }; ml.onblur = () => { d.editMail = false; saveDraft(d.doc, d); render(); }; } }
function custSign(d, roles, title) {
  return `<section class="sec"><h2 class="h2">${esc(title || 'ご署名いただく方')}</h2>${roles.length > 1 ? `<div class="chips">${roles.map(s => `<button data-act="signer" data-v="${s}" class="${d.signer === s ? 'sel' : ''}">${s}</button>`).join('')}</div>` : ''}
    ${d.signer === 'その他' ? inp('signerName', d.signerName, { ph: 'ご関係(例 ご親戚)', keep: 1 }) : ''}
    ${d.signer ? `<button class="signbox" data-act="sign">${d.sign ? `<img alt="ご署名" src="${d.sign}">` : '<span>こちらを押して、ご署名をお願いいたします</span>'}</button>${d.sign ? '<button class="link" data-act="sign">書き直す</button>' : ''}` : ''}</section>`;
}
const mailOk = d => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email || '');
const signOk = d => d.signer && d.sign && (d.signer !== 'その他' || (d.signerName || '').trim());
const custNeed = (d, mail) => mail && !mailOk(d) ? 'メールアドレスをご入力ください' : !d.signer ? 'ご署名いただく方をお選びください' : 'ご署名をお願いいたします';
const custTop = (title, d) => `<div class="view cust"><div class="bar-top"><button class="link" data-act="edit">‹ 施工者の画面に戻る</button></div><h1 class="title big">${esc(title)}</h1>
  <div class="cust-head"><div>${esc(C.no ? 'ご注文 #' + C.no : '')}</div><div>${esc(C.name ? C.name + ' 様' : '')}</div></div>`;
const sumLines = (lines, disc) => `<ul class="sum">${lines.map(l => { const it = l.kind === 'free' ? null : priceOf(l.id), a = lineAmount(l); return `<li><span>${a == null ? '—' : yen(a)}</span>${esc(it ? it.name : l.name)}${l.qty > 1 && it ? ' ×' + l.qty : ''}${l.why ? `<em class="plain">${esc(l.why)}</em>` : ''}</li>`; }).join('')}${disc && disc.amount ? `<li><span>−${yen(disc.amount)}</span>値引き<em class="plain">${esc(disc.why)}</em></li>` : ''}</ul>`;
const taxIn = t => Math.floor(t * 10 / 110);

const MONEY = {
  // ── 追加費用(作業の前に同意の署名まで。お金は③お会計で・12/16 嵐さん「お金の受け取りが差額になる」) ──
  tsuika: {
    init: () => ({ mode: '', unit: NU() > 1 ? '' : 0, lines: [], discount: { amount: '', why: '' }, priceVer: C.priceVer || '', stage: 'edit', received: '', addressee: C.name || '', addresseeEdited: false, cancelWhy: '', agreedAt: '', shown: false, now: false, replaces: '' }),
    total: x => linesTotal(x.lines) - (+x.discount.amount || 0),
    edit() {
      const d = cur, x = d.x, T = MONEY.tsuika.total(x);
      let body = topBar(d) + `<h1 class="title">追加費用</h1>`;
      if (x.stage !== 'edit') x.stage = 'edit'; // 前の版の下書き(同意ずみは一覧へ移した)
      {
        if (!x.replaces && !d.more) body += `<div class="chips"><button data-act="tsmode" data-v="none" class="${x.mode === 'none' ? 'sel' : ''}">追加なし</button><button data-act="tsmode" data-v="paid" class="${x.mode === 'paid' ? 'sel' : ''}">追加あり</button></div>`;
        if (x.replaces) body += `<div class="card"><p>前の同意の中身を直しています。お客様の署名をもらい直します。</p></div>`;
        if (x.mode === 'paid' && NU() > 1) body += `<section class="sec"><h2 class="h2">どの台の分ですか</h2><div class="chips">${allUnits().concat([0]).map(u => `<button data-act="setx" data-k="unit" data-v="${u}" class="${x.unit !== '' && String(x.unit) === String(u) ? 'sel' : ''}">${unitName(u)}</button>`).join('')}</div><p class="small muted">2台目の工事が別の日になる時は、台ごとに分けて同意をもらいます。</p></section>`;
        if (x.mode === 'none') body += `<p class="muted small">「追加なし」を記録します(あとで「追加あり」にもできます)。</p>` + foot('tsnone', '追加なしで記録する', true);
        if (x.mode === 'paid') {
          const errs = x.lines.filter(l => lineErr(l, false)).length, dmax = C.discountMax || 0, da = +x.discount.amount || 0;
          body += `<section class="sec"><h2 class="h2">追加の品目</h2><div class="items">${linesHtml('x.lines', x.lines, false)}</div></section>
            <section class="sec"><h2 class="h2">値引き</h2>${dmax ? `${inp('x.discount.amount', x.discount.amount, { numeric: 1, re: 1, ph: '値引きの額(' + yen(dmax) + 'まで)' })}${da ? inp('x.discount.why', x.discount.why, { ph: '値引きの理由(必ず)' }) : ''}${da > dmax ? `<p class="field-err">${yen(dmax)}までです。超える時はカスタマーへ電話</p>` : ''}` : '<p class="small muted">値引きの上限が決まるまで使えません。値引きを頼まれたらカスタマーへ電話してください。</p>'}</section>
            <div class="total"><span>合計(税込)</span><b>${yen(T)}</b><small>うち消費税 ${yen(taxIn(T))}</small></div>`;
          const unitOk = NU() <= 1 || x.unit !== '';
          const ok = unitOk && x.lines.length && !errs && da <= dmax && (!da || x.discount.why.trim()) && T >= 0;
          body += foot('tocust', ok ? 'お客様に見せる画面へ(作業の前に)' : !unitOk ? 'どの台の分かを選んでください' : x.lines.length ? '赤い枠の所を入れると、次へ進めます' : '品目を足すと、次へ進めます', ok);
        }
      }
      app.innerHTML = `<div class="view">${head()}${body}</div>`;
    },
    cust() {
      const d = cur, x = d.x, T = MONEY.tsuika.total(x), ok = signOk(d) && mailOk(d);
      app.innerHTML = custTop('追加工事のご確認', d) + `<p>作業の前に、${NU() > 1 ? esc(unitName(x.unit)) + 'の' : ''}追加工事の内容と金額をご確認くださいますようお願いいたします。</p>${sumLines(x.lines, x.discount)}
        <div class="total"><span>合計(税込)</span><b>${yen(T)}</b><small>うち消費税 ${yen(taxIn(T))}・お支払いは現金にてお願いいたします</small></div>
        <p class="agree">説明を受け、上記の内容と金額で工事を依頼します。</p><p class="small muted">お支払いは、作業後のお会計にてお願いいたします。${(C.docs || []).indexOf('kaitori') >= 0 ? '古いエアコンの買取がある場合は、買取代金を差し引いた額を頂戴いたします。' : ''}</p>${custMail(d)}${custSign(d, ['ご本人(ご注文の方)', 'ご家族', 'お住まいの方(入居者)', 'その他'])}</div>` + foot('tsagree', ok ? '同意して署名しました' : custNeed(d, 1), ok);
      bindMail(d);
    },
  },
  // ── 返金(何の返金か・金額 → お客様が受け取りの署名 → 現金を渡す → 送る) ──
  henkin: {
    init: () => ({ reason: '', memo: '', amount: '', called: false, stage: 'edit', handedAt: '', shown: false, now: false, refundOf: '' }),
    edit() {
      const d = cur, x = d.x;
      let body = topBar(d) + `<h1 class="title">返金証明書</h1><p class="small muted">注文の時に払ってもらった物を現地で返す時に使います。その日にもらった追加をやめた・金額を間違えた時は、追加の訂正版にします。</p>`;
      if (x.stage === 'receipt') { // 返金の控えの画面(お客様が撮れる)
        app.innerHTML = `<div class="view receipt"><div class="rc"><div class="rc-h">返金の控え</div><div class="rc-to">${esc(C.name || '')} 様</div><div class="rc-yen">${yen(x.amount)}</div><div class="rc-sub">現金にてご返金いたしました</div>
          <div class="rc-row">${esc(x.reason)}${x.memo ? '・' + esc(x.memo) : ''}</div><div class="rc-row">${esc(new Date().toLocaleDateString('ja-JP'))}</div><div class="rc-row">株式会社AiCON 担当 ${esc(me().name)}</div><div class="rc-row small">受付番号 ${esc(d.t.slice(0, 8))}</div></div>
          <p class="small muted">この画面は、お手元のスマートフォンで撮影していただけます。</p>
          <section class="sec staff">${chk('x.shown', x.shown, '(施工者が押す)お客様にこの画面を見せた・撮ってもらった', { keep: 1 })}${chk('x.now', x.now, 'お客様が、今すぐメールで欲しいと言った(言われた時だけ)', { keep: 1 })}
          <p class="small muted">${x.now ? '返金証明書のPDFを今すぐメールで送ります。' : '返金証明書のPDFは、作業完了チェック表といっしょに1通のメールで届きます。'}</p></section></div>` + foot('submit', x.shown ? 'この内容で送る' : '先に、お客様に見せてください', !!x.shown);
        return;
      }
      if (x.stage === 'signed') {
        body += `<div class="card"><p><b>お客様の署名をもらいました。</b>${yen(x.amount)} を現金でお渡しください。</p></div>` + foot('hkhand', '現金を渡しました: 控えの画面へ', true);
      } else {
        body += `<section class="sec"><h2 class="h2">何の返金か</h2><div class="chips">${C.henkinWhy.map(v => `<button data-act="setx" data-k="reason" data-v="${v}" class="${x.reason === v ? 'sel' : ''}">${v}</button>`).join('')}</div>${inp('x.memo', x.memo, { ph: 'メモ(例 配管延長の取り消し)' })}</section>
          <section class="sec"><h2 class="h2">返す金額(現金)</h2>${inp('x.amount', x.amount, { numeric: 1, re: 1, ph: '金額' })}</section>
          <section class="sec">${chk('x.called', x.called, '返金のことを、カスタマーに電話しました')}</section>`;
        const ok = x.reason && +x.amount > 0 && x.called;
        body += foot('tocust', ok ? 'お客様に見せる画面へ' : 'たりない所があります', ok);
      }
      app.innerHTML = `<div class="view">${head()}${body}</div>`;
    },
    cust() {
      const d = cur, x = d.x, ok = signOk(d) && mailOk(d);
      app.innerHTML = custTop('返金のご確認', d) + `<div class="total"><span>お返しする金額(現金)</span><b>${yen(x.amount)}</b><small>${esc(x.reason)}${x.memo ? '・' + esc(x.memo) : ''}</small></div>
        <p class="agree">上記の金額を確かに受領しました。</p>${custMail(d)}${custSign(d, ['ご本人(ご注文の方)', 'ご家族', 'お住まいの方(入居者)', 'その他'])}</div>` + foot('hksigned', ok ? '署名しました' : custNeed(d, 1), ok);
      bindMail(d);
    }
  },
  // ── 買取(1台ずつ・売る方の確認まで。ペンの署名と現金は③お会計で・総括の決め12/16) ──
  kaitori: {
    unit: () => ({ photo: '', maker: '', model: '', serial: '', year: '', parts: { 室内機: true, 室外機: true, リモコン: true, other: '' }, state: '', why: '', price: '' }),
    init: () => ({ mode: '', checks: { works: true, home: false, owner: '', suspicious: false }, units: [MONEY.kaitori.unit()], seller: { name: C.name || '', addr: C.addr || '', job: '', jobOther: '', birth: '', tel: '' }, pen: false, stage: 'edit', handedAt: '' }),
    age(b) { const m = String(b || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return -1; const n = new Date(); let a = n.getFullYear() - +m[1]; if (n.getMonth() + 1 < +m[2] || (n.getMonth() + 1 === +m[2] && n.getDate() < +m[3])) a--; return a; },
    edit() {
      const d = cur, x = d.x, K_ = MONEY.kaitori;
      let body = topBar(d) + `<h1 class="title">買取</h1>`;
      if (x.stage === 'signed') x.stage = 'ready'; // 前の版の下書き
      body += `<div class="chips"><button data-act="setx" data-k="mode" data-v="none" class="${x.mode === 'none' ? 'sel' : ''}">買取なし</button><button data-act="setx" data-k="mode" data-v="buy" class="${x.mode === 'buy' ? 'sel' : ''}">買取あり</button></div>`;
      if (x.mode === 'none') { app.innerHTML = `<div class="view">${head()}${body}${foot('ktnone', '買取なしで記録する', true)}</div>`; return; }
      if (x.mode !== 'buy') { app.innerHTML = `<div class="view">${head()}${body}</div>`; return; }
      const c = x.checks, a = K_.age(x.seller.birth), y = new Date().getFullYear();
      // 12/18 嵐さん「とりあえずいらない」→「冷えない・動かない機械は買いません」の確かめは外した(設計 6-1 の金属くずの件は総括へ)
      body += `<section class="sec"><h2 class="h2">買う前に</h2>${chk('x.checks.home', c.home, '家庭用のエアコンです(業務用は画面で受けず、カスタマーへ)')}</section>`;
      if (c.home) {
        body += x.units.map((u, i) => { const b = 'x.units.' + i; return `<section class="sec unit"><h2 class="h2">${i + 1}台目${x.units.length > 1 ? `<button class="link small del" data-act="kdel" data-i="${i}">消す</button>` : ''}</h2>
          
          ${sel(b + '.maker', u.maker, ['ダイキン', 'パナソニック', '三菱電機', '日立', '東芝', 'シャープ', '富士通ゼネラル', 'コロナ', 'アイリスオーヤマ', 'その他'], 'メーカー')}
          <div class="row2">${inp(b + '.model', u.model, { ph: '型番' })}<button class="btn ghost small" data-act="kunread" data-i="${i}">読めない</button></div>
          ${inp(b + '.serial', u.serial, { ph: '製造番号' })}${inp(b + '.year', u.year, { numeric: 1, re: 1, ph: '製造年(例 2019)' })}${u.year && y - u.year > 15 ? '<p class="field-err">製造から15年を超えています。買うかは今の決まりのまま</p>' : ''}
          <div class="ckrow">${['室内機', '室外機', 'リモコン'].map(k => chk(b + '.parts.' + k, u.parts[k], k)).join('')}</div>${inp(b + '.parts.other', u.parts.other, { ph: 'その他(あれば)' })}
          ${inp(b + '.state', u.state, { ph: '状態・付属品・備考' })}${inp(b + '.why', u.why, { ph: '交換の理由(お客様に聞く)' })}
          ${inp(b + '.price', u.price, { numeric: 1, re: 1, ph: '買取金額(税込)' })}${+u.price > 5000 ? '<p class="field-err">5,000円を超えています。打ち間違いではありませんか</p>' : ''}</section>`; }).join('')
          + (x.units.length < 5 ? `<div class="btns"><button class="btn ghost" data-act="kadd">もう1台足す</button></div>` : '');
        const sl = x.seller;
        body += `<section class="sec"><h2 class="h2">売る方(お客様から聞く・毎回)</h2>${inp('x.seller.name', sl.name, { ph: '氏名' })}${inp('x.seller.addr', sl.addr, { ph: '住所' })}
          ${sel('x.seller.job', sl.job, C.jobs || [], '職業')}${sl.job === 'その他' ? inp('x.seller.jobOther', sl.jobOther, { ph: '職業' }) : ''}
          ${inp('x.seller.birth', sl.birth, { type: 'date', re: 1, ph: '生年月日' })}${a >= 0 && a < 18 ? '<p class="field-err">18歳未満の方からは買い取れません</p>' : ''}${inp('x.seller.tel', sl.tel, { ph: '電話', attr: 'inputmode="tel"' })}</section>
          <section class="sec"><h2 class="h2">持ち主</h2><div class="chips">${['ご本人の持ち物', '同居のご家族の持ち物(持ち主が同意)', '持ち主ではない(賃貸の備え付け・リースなど)'].map(v => `<button data-act="setx" data-k="checks.owner" data-v="${v}" class="${c.owner === v ? 'sel' : ''}">${v}</button>`).join('')}</div>
          ${/持ち主ではない/.test(c.owner) ? '<div class="card warn"><p>買い取りません。古い機械をどうするかはカスタマーへ電話してください。</p></div>' : ''}
          ${chk('x.checks.suspicious', c.suspicious, '申し出が怪しい(住所が違う・盗んだ物かもしれない)')}${c.suspicious ? '<div class="card warn"><p>買わずに、カスタマーへ電話してください。</p></div>' : ''}</section>
          <p class="small muted">この情報は、買い手の株式会社ARが古物の帳簿として持ちます。PDFには生年月日と職業は出しません。</p>`;
      }
      const ok = K_.ready(x);
      app.innerHTML = `<div class="view">${head()}${body}${ok ? '<p class="small muted">ご署名(タッチペン)と現金は、③お会計でいただきます。</p>' : ''}${foot('ktready', ok ? '入力しました(ご署名は③お会計で)' : 'たりない所があります', ok)}</div>`;
    },
    ready(x) {
      const c = x.checks, sl = x.seller, a = MONEY.kaitori.age(sl.birth);
      return c.home && /^(ご本人|同居)/.test(c.owner) && !c.suspicious && x.units.every(u => u.maker && u.model && (u.parts.室内機 || u.parts.室外機 || u.parts.リモコン || u.parts.other) && u.price !== '')
        && sl.name && sl.addr && sl.job && sl.tel && a >= 18;
    }
  },
  // ── 現地見積もり(案は3つまで・部屋ごとに機種と追加工事 → お客様にメールを確かめてもらう → 送る) ──
  mitsumori: {
    room: () => ({ type: '交換', place: '', tatami: '', productId: '', warranty: false, q: '', lines: [], note: '' }),
    band: tt => tt <= 10 ? '2.2〜2.8kW' : tt <= 14 ? '3.6〜4.0kW' : tt <= 18 ? '5.6kW' : '6.3kW以上',
    // 標準工事は交換か新規と、機種の畳数の帯で決まる(Shopifyの品目・窓口でも同じ決め方)
    work(r) { const pr = MONEY.mitsumori.prod(r.productId); if (!pr) return null; const b = MONEY.mitsumori.band(pr.tatami); return (C.catalog || []).find(x => x.kind === '標準工事・' + r.type && x.band === b) || null; },
    // 延長保証の段はサイトと同じく本体1台の値段で決まる(窓口も同じ決め方)
    warranty(r) { const pr = MONEY.mitsumori.prod(r.productId); if (!pr || !r.warranty) return null; return (C.catalog || []).filter(x => x.kind === '延長保証').find(x => { const m = x.title.replace(/,/g, '').match(/（(?:(\d+)円?)?〜(?:(\d+)円)?）/); if (!m) return false; const lo = m[1] ? +m[1] : 0, hi = m[2] ? +m[2] : Infinity; return pr.price >= lo && pr.price <= hi; }) || null; },
    init: () => ({ plans: [{ name: 'A案', rooms: [MONEY.mitsumori.room()] }], priceVer: C.priceVer || '', note: '', tab: 0 }),
    prod: id => (C.catalog || []).find(p => p.id === id),
    planTotal(p) { const M = MONEY.mitsumori; return p.rooms.reduce((t, r) => { const pr = M.prod(r.productId), w = M.work(r), wr = M.warranty(r); return t + (pr ? pr.price : 0) + (w ? w.price : 0) + (wr ? wr.price : 0) + linesTotal(r.lines); }, 0); },
    edit() {
      const d = cur, x = d.x, M = MONEY.mitsumori, pi = Math.min(x.tab || 0, x.plans.length - 1), p = x.plans[pi];
      let body = topBar(d) + `<h1 class="title">見積書</h1><p class="small muted">その場では注文を受けません。お客様には「メールのリンクからお願いします」と伝えます。有効期限は${C.estDays || 3}日で、その間は今日の値段のままです。</p>
        <div class="chips">${x.plans.map((q, i) => `<button data-act="mtab" data-i="${i}" class="${i === pi ? 'sel' : ''}">${esc(q.name)} ${yen(M.planTotal(q))}</button>`).join('')}${x.plans.length < 3 ? '<button data-act="mplan">＋ 案を足す</button>' : ''}</div>`;
      body += p.rooms.map((r, ri) => {
        const b = 'x.plans.' + pi + '.rooms.' + ri, pr = M.prod(r.productId), q = (r.q || '').trim();
        const cands = (C.catalog || []).filter(c => c.kind === '本体' && (!r.tatami || c.tatami === +r.tatami) && (!q || c.title.indexOf(q) >= 0)).slice(0, 30), w = M.work(r);
        return `<section class="sec unit"><h2 class="h2">お部屋 ${ri + 1}${p.rooms.length > 1 ? `<button class="link small del" data-act="mrdel" data-i="${ri}">消す</button>` : ''}</h2>
          ${inp(b + '.place', r.place, { ph: 'お部屋(例 寝室)' })}<div class="chips">${['交換', '新規'].map(v => `<button data-act="setp" data-p="${b}.type" data-v="${v}" class="${r.type === v ? 'sel' : ''}">${v}</button>`).join('')}</div>
          ${sel(b + '.tatami', String(r.tatami || ''), ['6', '8', '10', '12', '14', '18', '20', '23', '26', '29'], '畳数')}
          ${pr ? `<div class="item"><div class="item-t"><span>${esc(pr.title)}</span><button class="link small" data-act="setp" data-p="${b}.productId" data-v="">選び直す</button></div><div class="qty"><span class="muted small">本体</span><span class="amt">${yen(pr.price)}</span></div>
              <div class="qty"><span class="muted small">${esc(w ? w.title : '標準工事(見つかりません)')}</span><span class="amt">${w ? yen(w.price) : ''}</span></div></div>
              ${chk(b + '.warranty', r.warranty, '延長保証(本体10年)を付ける' + (M.warranty(r) ? ` ${yen(M.warranty(r).price)}` : ''))}`
            : `${inp(b + '.q', r.q, { ph: '機種を探す(メーカー・型番)', re: 1 })}<div class="plist">${cands.map(c => `<button class="row" data-act="setp" data-p="${b}.productId" data-v="${c.id}"><span>${esc(c.title)}</span><span class="st">${yen(c.price)}</span></button>`).join('') || '<p class="muted small">見つかりません</p>'}</div>`}
          <h3 class="h3">追加工事</h3><div class="items">${linesHtml(b + '.lines', r.lines, true)}</div>${inp(b + '.note', r.note, { ph: 'メモ(お客様に見せる)' })}</section>`;
      }).join('') + `<div class="btns"><button class="btn ghost" data-act="mroom">お部屋を足す</button>${x.plans.length < 3 ? '<button class="btn ghost" data-act="mcopy">この案を写して別の案を作る</button>' : ''}${x.plans.length > 1 ? '<button class="btn ghost" data-act="mpdel">この案を消す</button>' : ''}</div>
        <div class="total"><span>${esc(p.name)} 合計(税込)</span><b>${yen(M.planTotal(p))}</b>${p.rooms.some(r => r.lines.some(l => lineAmount(l) == null)) ? '<small>金額が空の行はカスタマーが入れてから送ります</small>' : ''}</div>
        <section class="sec"><h2 class="h2">お客様のメール</h2>${inp('email', d.email, { type: 'email', ph: 'メールアドレス', attr: 'inputmode="email"', keep: 1 })}</section>`;
      const ok = mailOk(d) && x.plans.every(q => q.rooms.length && q.rooms.every(r => M.prod(r.productId) && M.work(r) && !r.lines.some(l => lineErr(l, true))));
      app.innerHTML = `<div class="view">${head()}${body}${foot('tocust', ok ? 'お客様に見せる画面へ' : 'たりない所があります', ok)}</div>`;
    },
    cust() {
      const d = cur, x = d.x, M = MONEY.mitsumori;
      app.innerHTML = custTop('お見積もりのご確認', d) + x.plans.map(p => `<div class="total"><span>${esc(p.name)}</span><b>${yen(M.planTotal(p))}</b><small>${esc(p.rooms.map(r => (M.prod(r.productId) || {}).title).join(' / '))}</small></div>`).join('')
        + `<p>お見積書をメールにてお送りいたします。ご注文は、メール内の「この内容で注文する」からお手続きをお願いいたします。有効期限は${C.estDays || 3}日間です。</p>${custMail(d)}</div>` + foot('submit', mailOk(d) ? 'このメールに送る' : 'メールを入れてください', mailOk(d));
      bindMail(d);
    }
  }
};
function kaitoriTotalOf(x) { return x.units.reduce((t, u) => t + (+u.price || 0), 0); }


// ───── ③お会計(追加と買取の差額を1回だけ・12/16 嵐さんOK) ─────
// 書類は全額のまま別々(領収書=AiCON・買取=AR)。控えの画面とメールに差し引きを出す。差し引く時だけ同意の1行(経理トップの勧め)
// 買取のペンの署名はここで1回(警察署に確かめた買取の文は変えない・同意の1行も同じ署名で)
function okParts() {
  const its = tsItems().filter(it => it.mode === 'agreed' && it.wait !== 'hold' && !needsGo(it)), od = getDraft('okaikei'), sel = (od && od.x && od.x.sel) || {}, def = deferred();
  const isToday = it => sel[it.t] !== undefined ? !!sel[it.t] : def.indexOf(it.t) < 0;
  const today = its.filter(isToday), later = its.filter(it => !isToday(it));
  const kd_ = getDraft('kaitori');
  const k = kd_ && !kd_.queued && kd_.x && kd_.x.mode === 'buy' && kd_.x.stage === 'ready' && MONEY.kaitori.ready(kd_.x) ? kd_ : null;
  const T = today.reduce((a, it) => a + (+it.total || 0), 0), K = k ? kaitoriTotalOf(k.x) : 0;
  // 買取との差し引きは、今日いただく追加とだけ。台の若い追加から順に充てる(Fableの設計 B-7)
  let rest = Math.min(T, K); const offs = {}; today.forEach(it => { const o = Math.min(+it.total || 0, rest); offs[it.t] = o; rest -= o; });
  // お会計のあとで、もう現金を受け渡した追加・買取を「直す」(訂正)時は、差の現金を画面ではまだ扱わない(全額をもう一度受け渡す間違いを防ぐ)
  const paidBefore = doc => { const r = recOf(doc); return r && (r.mode === 'paid' || r.mode === 'buy'); };
  const blockFix = !!(today.some(it => it.local && it.local.fix && tsItems().some(z => z.mode === 'paid')) || (k && k.fix && paidBefore('kaitori')));
  return { its: its, today: today, later: later, t: today.length ? today : null, k: k, T: T, K: K, net: T - K, off: Math.min(T, K), offs: offs, blockFix: blockFix };
}
const consentText = (K, off) => '買取代金 ' + yen(K) + (off < K ? ' のうち ' + yen(off) : '') + ' を、株式会社AiCONの追加工事代に充てることに同意します。';
function openOkaikei() {
  if (!me().name) { needName = true; renderDocs(); return; }
  const p = okParts(); if (!p.its.length && !p.k) { toast('お会計する物がありません'); return; }
  let d = getDraft('okaikei');
  const em = (p.today.concat(p.later).map(it => it.local && it.local.email).filter(Boolean)[0]) || (p.k && p.k.email) || C.email || '';
  if (!d) { d = { t: uid(), doc: 'okaikei', stage: 'staff', x: { shown: false, now: false, pen: false, paidAt: '', snap: null, sel: {}, pre: {}, addressee: C.name || '' }, signer: 'ご本人', sign: '', strokes: [], email: em, marked: false }; }
  d.x.sel = d.x.sel || {}; d.x.pre = d.x.pre || {}; if (d.x.addressee == null) d.x.addressee = C.name || '';
  cur = d; saveDraft('okaikei', d); view = 'okaikei'; render(); window.scrollTo(0, 0);
}
function renderOkaikei() {
  const d = cur, x = d.x, p = okParts(), t = p.t, k = p.k;
  if (!p.its.length && !k) { ls.del(kd('okaikei')); view = 'docs'; return renderDocs(); }
  // お客様に見せたあとで追加・買取の中身が変わった → 施工者の画面からやり直す
  if (d.stage === 'cust' && x.snap && (x.snap.T !== p.T || x.snap.K !== p.K)) { d.stage = 'staff'; d.sign = ''; d.strokes = []; x.shown = false; x.pen = false; saveDraft('okaikei', d); toast('追加か買取の中身が変わったので、お会計をやり直します'); }
  const units = k ? k.x.units.length : 0;
  if (p.blockFix) {
    app.innerHTML = `<div class="view">${head()}<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button></div><h1 class="title">お会計</h1>
      <div class="card warn"><p><b>お会計のあとで、追加か買取の中身を直しています。</b></p><p>前の書類で、お金はもう受け渡してあります。差の現金の受け渡しは、画面ではまだ受けません。カスタマーへ電話してください。</p></div>
      <div class="btns"><button class="btn ghost" data-act="okdropfix">直すのをやめる(前の書類のまま)</button></div></div>` + foot('', 'カスタマーへ電話してください', false);
    return;
  }
  // 今日いただく分(追加が同意ずみの時): 行ごとに「今日いただく/次の日にいただく」・作業より先に受け取る時は先払い
  const selHtml = p.its.length ? `<section class="sec"><h2 class="h2">今日いただく分</h2>${p.its.map(it => { const on = p.today.indexOf(it) >= 0, pre = !!x.pre[it.t];
    return `<div class="pay-item"><div class="pay-row"><span>${esc(tsShort(it.unit))}</span><span class="amt">${yen(it.total)}</span></div>
      <div class="chips"><button data-act="oksel" data-t="${esc(it.t)}" data-v="1" class="${on ? 'sel' : ''}">今日いただく</button><button data-act="oksel" data-t="${esc(it.t)}" data-v="0" class="${on ? '' : 'sel'}">次の日にいただく</button></div>
      ${on ? `<label class="ck"><input type="checkbox" data-okpre="${esc(it.t)}" ${pre ? 'checked' : ''}><span>この追加の作業はまだ(先にお預かりする)</span></label>${pre ? `<div class="card warn"><p>${NU() > 1 && +it.unit ? esc(unitName(it.unit)) + 'の作業はまだです。' : 'この追加の作業はまだです。'}先にお預かりします。</p></div>` : ''}`
        : `<p class="small muted">${esc(tsShort(it.unit))}は、同意ずみのまま残ります。次の訪問でいただきます。</p>`}</div>`; }).join('')}</section>` : '';
  if (d.stage !== 'cust' && !t && !k) {
    app.innerHTML = `<div class="view">${head()}<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button></div><h1 class="title">お会計</h1>${selHtml}
      <div class="card"><p>今日いただく物はありません。同意ずみの追加は、次の訪問のお会計でいただきます。</p></div></div>` + foot('okdefer', '今日はいただかない(次の日に)', true);
    bindOkPre(d); return;
  }
  if (d.stage !== 'cust') {
    const rowT = t ? `<tr><th>受け取る</th><td>追加の工事代${p.today.length > 1 ? ' ' + p.today.length + '件' : ''}<span class="company">株式会社AiCON</span></td><td class="amount">${k && p.net < 0 ? '− ' : ''}${yen(p.T)}</td></tr>` : '';
    const rowK = k ? `<tr><th>渡す</th><td>買取 ${units}台<span class="company">株式会社AR</span></td><td class="amount">${t && p.net >= 0 ? '− ' : ''}${yen(p.K)}</td></tr>` : '';
    const netLabel = p.net > 0 ? 'お客様から受け取る(現金)' : p.net < 0 ? 'お客様に渡す(現金)' : '現金のやり取りはありません';
    const btn = p.net > 0 ? yen(p.net) + ' を受け取りました' : p.net < 0 ? yen(-p.net) + ' をお渡ししました' : '現金のやり取りなしで進む';
    app.innerHTML = `<div class="view">${head()}<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button></div><h1 class="title">お会計</h1>${selHtml}
      <section class="settlement" aria-label="お会計の計算"><table class="ledger"><tbody>${p.net >= 0 ? rowT + rowK : rowK + rowT}</tbody></table>
        <div class="net"><h3>${netLabel}</h3><p class="amount">${yen(Math.abs(p.net))}</p></div></section>
      <p class="document-note">${t && k ? `書類は全額のまま別々に作ります(${p.net >= 0 ? `領収書 ${yen(p.T)}・買取 ${yen(p.K)}` : `買取 ${yen(p.K)}・領収書 ${yen(p.T)}`})。` : ''}${k ? '次の画面で、売る方にタッチペンでご署名をいただきます。' : '次の画面を、お客様に見せます。'}</p>
      ${t ? `<section class="sec"><h2 class="h2">領収書の宛名</h2><input id="okaddr" value="${esc(x.addressee || '')}" aria-label="領収書の宛名"></section>` : ''}
      <div class="help-links">${p.net >= 0 && t ? '<button class="text-button" data-act="okhelp" data-v="nocash">現金が無い・足りないお客様</button><button class="text-button" data-act="okhelp" data-v="diff">額が違う・おつりが無い</button>' : '<button class="text-button" data-act="okhelp" data-v="nogive">渡す現金が無い</button><button class="text-button" data-act="okhelp" data-v="diff">額が違う</button>'}</div>
      ${x.help === 'nocash' ? `<div class="card warn"><p>カスタマーへ電話してください。カスタマーが請求のリンクを送ります。追加は「取りやめ」で閉じます${k ? '(買取はそのまま進め、買取の全額を現金でお渡しします)' : ''}。次の訪問でいただく時は、上で「次の日にいただく」を押します。</p>${t ? `<div class="btns"><button class="btn ghost" data-act="tsitem" data-t="${esc(t[0].t)}">追加を取りやめにする</button></div>` : ''}</div>` : ''}
      ${x.help === 'diff' ? '<div class="card warn"><p>お金を受け渡す前に、カスタマーへ電話してください。額はこの画面で変えられません。</p></div>' : ''}
      ${x.help === 'nogive' ? '<div class="card warn"><p>カスタマーへ電話してください。決まるまで、お会計は終わりません。</p></div>' : ''}
      </div>` + foot('okgo', btn, true);
    const ad = $('#okaddr'); if (ad) ad.oninput = () => { x.addressee = ad.value; saveDraft('okaikei', d); };
    bindOkPre(d);
    return;
  }
  // お客様に見せる控え(お客様が撮れる・電波が無くても出る)
  const day = new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });
  let sum;
  if (t && k) sum = `<p class="receipt-equation">${p.net >= 0 ? `お受け取り ${yen(p.T)} − 買取 ${yen(p.K)}` : `買取 ${yen(p.K)} − お受け取り ${yen(p.T)}`}</p>
      <p class="receipt-net">= ${p.net === 0 ? '<span class="statement">現金のお受け渡しはございません</span>' : `差額 <span class="amount">${yen(Math.abs(p.net))}</span> <span class="statement">${p.net > 0 ? 'を現金にて領収いたしました' : 'を現金にてお支払いいたしました'}</span>`}</p>
      <p class="consent">${esc(consentText(p.K, p.off))}</p>`;
  else if (t) sum = `<p class="receipt-net">追加工事代 <span class="amount">${yen(p.T)}</span> <span class="statement">を現金にて領収いたしました</span></p>`;
  else sum = `<p class="receipt-net">買取代金 <span class="amount">${yen(p.K)}</span> <span class="statement">を現金にてお支払いいたしました</span></p>`;
  const paperT = (p.today || []).map(it => { const off = p.offs[it.t] || 0, tot = +it.total || 0; return `<section class="paper"><h3>領収書${p.today.length > 1 || NU() > 1 ? '(' + esc(tsShort(it.unit)) + ')' : ''}</h3><p class="to">${esc(x.addressee || '')} 様</p><p class="paper-amount">${yen(tot)}</p><p class="tax">(税込・うち消費税 ${yen(taxIn(tot))})</p>
      <p class="detail">但し エアコン追加工事代として</p><p class="detail">${off ? `内訳 現金 ${yen(tot - off)}・買取代金との差し引き ${yen(off)}` : '現金にて領収いたしました'}</p>${x.pre[it.t] ? '<p class="detail">工事の前にお預かりいたしました(工事は後日)</p>' : ''}<p class="detail">株式会社AiCON 担当 ${esc(me().name)}</p><p class="registration">AiCONは適格請求書発行事業者の登録をしておりません</p></section>`; }).join('');
  const paperK = k ? `<section class="paper"><h3>買取代金</h3><p class="paper-amount">${yen(p.K)}</p><ul class="sum">${k.x.units.map((u, i) => `<li><span>${yen(u.price)}</span>${i + 1}台目 ${esc(u.maker)} ${esc(u.model)}<em class="plain">${esc(['室内機', '室外機', 'リモコン'].filter(z => u.parts[z]).join('・'))}${u.year ? '・' + u.year + '年製' : ''}</em></li>`).join('')}</ul>
      <p class="detail">${t ? (p.off === p.K ? '追加工事代のお支払いに充当いたしました(現金でのお支払いはございません)' : `うち ${yen(p.off)} は追加工事代のお支払いに充当し、現金にて ${yen(p.K - p.off)} をお支払いいたしました`) : '現金にてお支払いいたしました'}</p><p class="detail">買い手 ${esc((C.buyer || {}).name || '株式会社AR')}</p>
      <div class="oath"><b>私は、以下の内容を確認し、すべてに同意します。</b>${(C.oath || []).map(z => `<p>・${esc(z)}</p>`).join('')}</div>
      <p class="agree">私は、上記内容および買取金額に同意し、買取代金を確かに受領しました。</p></section>` : '';
  const sign = k ? `<section class="sign-area"><h2 class="h2">売る方ご本人のご署名(タッチペンで)</h2>${t ? '<p class="sign-note">こちらのご署名1回で、買取の書類と、上記の「追加工事代に充てる」ことへのご同意の両方にご署名いただいたものといたします。</p>' : ''}
      <button class="signbox" data-act="sign">${d.sign ? `<img alt="ご署名" src="${d.sign}">` : '<span>こちらを押して、ご署名をお願いいたします</span>'}</button>${d.sign ? '<button class="link" data-act="sign">書き直す</button>' : ''}
      <div class="staff">${chk('x.pen', x.pen, '(施工者が押す)タッチペンで書いてもらいました。指では書いてもらっていません', { keep: 1 })}</div></section>` : '';
  const hasCheck = (C.docs || []).indexOf('check') >= 0;
  const ok = x.shown && mailOk(d) && (!k || (d.sign && x.pen));
  const label = !mailOk(d) ? 'メールアドレスをご入力ください' : k && !d.sign ? 'ご署名をお願いいたします' : k && !x.pen ? 'タッチペンの確かめを押してください' : !x.shown ? '先に、お客様に見せてください' : 'この内容で送る';
  app.innerHTML = `<div class="view cust"><div class="bar-top"><button class="link" data-act="okback">‹ 施工者の画面に戻る</button></div><h1 class="title big">お会計の控え</h1>
    <div class="cust-head"><div>${esc(C.name ? C.name + ' 様' : '')}　${esc(day)}</div></div>
    <section class="receipt-summary">${sum}</section>${paperT}${paperK}${sign}
    <p class="small muted">受付番号 ${esc(d.t.slice(0, 8))}(書類番号はメールにてお知らせいたします)。この画面は、お手元のスマートフォンで撮影していただけます。</p>
    ${custMail(d)}
    <section class="sec staff">${chk('x.shown', x.shown, '(施工者が押す)お客様にこの画面を見せた・撮ってもらった', { keep: 1 })}${t ? chk('x.now', x.now, 'お客様が、今すぐメールで欲しいと言った(言われた時だけ)', { keep: 1 }) : ''}
    <p class="small muted">${t ? (x.now ? '領収書の控えを今すぐメールで送ります。' : hasCheck ? '領収書の控えは、作業完了チェック表といっしょに1通のメールで届きます。' : '領収書の控えは、「これで終わる」を押した時に1通のメールで届きます。') : ''}${k ? '買取の控えは、株式会社ARから別のメールで届きます。' : ''}</p></section></div>` + foot('oksend', label, ok);
  bindMail(d);
}
function bindOkPre(d) { document.querySelectorAll('[data-okpre]').forEach(el => { el.onchange = () => { d.x.pre[el.dataset.okpre] = el.checked; saveDraft('okaikei', d); render(); }; }); }
function okSubmit() {
  if (busy) return;
  const d = cur, x = d.x, p = okParts(), at = new Date().toISOString();
  if (!x.snap || x.snap.T !== p.T || x.snap.K !== p.K) { d.stage = 'staff'; saveDraft('okaikei', d); toast('中身が変わったので、お会計をやり直します'); return render(); }
  const rec = { id: d.t, tsuika: p.T, kaitori: p.K, net: p.net, at: at, paidAt: x.paidAt || at };
  // 追加は同意の記録と同じ通し札で送る(窓口は同じ行・同じ番号の続きにする。額と品目は同意の記録が正)
  for (const it of p.today) {
    const a = it.local, ag = it.ag || {}, off = p.offs[it.t] || 0, tot = +it.total || 0;
    const d2 = { t: it.t, doc: 'tsuika', signedAt: (a && a.signedAt) || at, signer: a ? a.signer : '', signerName: a ? a.signerName : '', sign: a ? a.sign : '', email: d.email, emailEdited: d.email !== (C.email || ''), more: a ? !!a.more : true, fix: a ? !!a.fix : false,
      x: { mode: 'paid', unit: +it.unit || 0, lines: a ? a.lines : ag.lines || [], discount: a ? a.discount : ag.discount || { amount: 0, why: '' }, priceVer: a ? a.priceVer : ag.priceVer || '', agreedAt: it.agreedAt || (a && a.agreedAt) || '',
        received: tot - off, shown: true, now: !!x.now, paidAt: rec.paidAt, okaikei: Object.assign({}, rec, { part: tot, off: off }), consentSign: off ? d.sign : undefined,
        addressee: x.addressee || '', addresseeEdited: (x.addressee || '') !== (C.name || ''), prepay: !!x.pre[it.t], replaces: (a && a.replaces) || undefined } };
    if (!queue('tsuika', d2, { noDraft: true, amount: tot })) return;
  }
  if (p.k) { const k = p.k; k.x.handedAt = rec.paidAt; k.x.pen = true; k.x.okaikei = rec; k.sign = d.sign; k.strokes = d.strokes; k.signAspect = d.signAspect; k.signer = 'ご本人'; k.signedAt = d.signedAt || at; k.marked = d.marked; k.email = d.email; k.emailEdited = d.email !== (C.email || ''); saveDraft('kaitori', k); if (!queue('kaitori', k)) return; }
  ls.set('gs_defer_' + P, { at: at, ts: p.later.map(it => it.t) });
  ls.set('gs_okaikei_' + P, okRecs().concat([{ at: at, T: p.T, K: p.K, net: p.net }]).slice(-10));
  ls.del(kd('okaikei'));
  view = 'docs'; cur = null;
  const nextStep = '次は' + (steps().indexOf('check') >= 0 ? '④作業完了チェック表' : '「これで終わる」') + 'です。';
  pendingScreen(d.t, nextStep);
  flush().then(() => { if (!stillWaiting(d.t)) return; const left = outbox().filter(z => z.p === P && !z.hold).length;
    app.innerHTML = `<div class="view center"><h1 class="title">${left ? '送信待ちに入れました' : '受け付けました'}</h1><p class="muted">${left ? '電波が戻ると送ります。' : 'お会計を記録しました。'}次は${steps().indexOf('check') >= 0 ? '④作業完了チェック表' : '「これで終わる」'}です。</p><button class="btn ghost" data-act="back">今日やることへ</button></div>`; });
}
// 今日はここまで(日延べ): 今日の書類をお客様へ1通で送って閉じる(窓口の「これで終わる」と同じ)。残りは次の訪問で同じリンクから
async function doNobi() {
  const rem = remain();
  if (!confirm('今日はここまでにしますか。今日の書類をお客様へ送って閉じます。' + (rem.length ? '\n残り: ' + rem.join('・') : ''))) return;
  if (outbox().some(z => z.p === P)) { toast('送信待ちがあります。電波のある所で、先に送ってください'); return flush(); }
  if (!navigator.onLine) { toast('電波のある所で押してください'); return; }
  let r; try { r = await call({ a: 'owari', p: P, k: K, v: APP_VER }, 120000); } catch (e) { toast('窓口に届きません。もう一度押してください'); return; }
  if (!r || !r.ok) { toast((r && r.error) || '送れませんでした'); return; }
  ls.set('gs_owari_' + P, new Date().toISOString());
  app.innerHTML = `<div class="view center"><h1 class="title">今日はここまでにしました</h1><p class="muted">${r.n ? '今日の書類を1通のメールでお客様へ送りました。' : '今日の書類のメールは、もう送ってあります。'}</p>
    ${rem.length ? `<div class="card"><p><b>残り</b></p><p>${esc(rem.join('・'))}</p></div>` : ''}<p class="muted">次の訪問の日に、同じリンクを開いてください。Notionの「完了」は、全部の台が済んでから押します。</p><button class="btn ghost" data-act="back">今日やることへ</button></div>`;
}
// 追加の1つを見る・直す・取りやめる(同意ずみ)/先払いを返す(作業がまだの時)
function openItem(t) { if (!me().name) { needName = true; return renderDocs(); } if (!tsItems().some(z => z.t === t)) return; cur = { doc: 'tsitem', it: t, x: { cancelWhy: '' } }; view = 'tsitem'; render(); window.scrollTo(0, 0); }
function renderItem() {
  const it = tsItems().find(z => z.t === cur.it), x = cur.x;
  if (!it) { view = 'docs'; return renderDocs(); }
  const lines = it.local ? it.local.lines : it.ag ? it.ag.lines : [];
  const lis = lines.map(l => { const a = l.amount != null && l.amount !== '' ? +l.amount : lineAmount(l); const nm = l.kind === 'free' ? l.name : (priceOf(l.id) || {}).name || l.name; return `<li><span>${a == null ? '' : yen(a)}</span>${esc(nm || '')}${+l.qty > 1 ? ' ×' + l.qty : ''}</li>`; }).join('');
  let body = `<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button></div>`;
  if (it.mode === 'paid' && workLeftOf(it) && !it.wait) {
    body += `<h1 class="title">${esc(tsShort(it.unit))}を取りやめる</h1><div class="card"><p>先にお預かりした <b>${yen(it.total)}</b> をお返しします。</p><p class="small muted">元の領収書 ${esc(it.no || '')}(${esc(md(it.at))})</p></div>
      <p class="small muted">その場でお返しする時は、返金証明書を書いて、お客様に受け取りのご署名をいただきます。電話で取りやめになった時は、カスタマーがお返しします。</p>`;
    app.innerHTML = `<div class="view">${head()}${body}</div>` + foot('tsrefund', '返金証明書を書く(' + yen(it.total) + ')', true);
    return;
  }
  if (it.mode !== 'agreed' || it.wait === 'hold') { // お会計ずみの追加を直す = 訂正版(前の形のまま)
    body += `<h1 class="title">${esc(tsLong(it.unit))}</h1><div class="card"><p>${esc(tsItemLabel(it))}${it.no ? ` <small>${esc(it.no)}</small>` : ''}</p>${lis ? `<ul class="sum">${lis}</ul>` : ''}</div>`;
    app.innerHTML = `<div class="view">${head()}${body}</div>` + (it.mode === 'paid' && !it.wait ? foot('tsrefix', '訂正として作り直す', true) : foot('', '送信待ちです。電波が戻ると送ります', false));
    return;
  }
  body += `<h1 class="title">${esc(tsLong(it.unit))}</h1><div class="card"><p><b>同意ずみ ${yen(it.total)}</b>・お会計まだ</p><p class="small muted">${esc(md(it.agreedAt || it.at))} ${esc(hm(it.agreedAt || it.at))} ${esc(it.by || '')} がお客様の同意をもらいました</p>${lis ? `<ul class="sum">${lis}</ul>` : ''}</div>
    <div class="btns"><button class="btn ghost" data-act="tsfix" data-t="${esc(it.t)}">中身を直す(署名をもらい直します)</button></div>
    <section class="sec"><h2 class="h2">取りやめ(お客様の申し出・現金が無い時)</h2><p class="small muted">現金が無い・足りない時は、カスタマーへ電話してください。カスタマーが請求のリンクを送ります。</p>${inp('x.cancelWhy', x.cancelWhy, { ph: '取りやめの理由(必ず)', keep: 1, re: 1 })}
    ${x.cancelWhy.trim() ? '<div class="btns"><button class="btn ghost" data-act="tscancel2">取りやめにする(現金なし・カスタマーへ)</button></div>' : '<p class="small muted">理由を書くと、取りやめのボタンが出ます。</p>'}</section>`;
  app.innerHTML = `<div class="view">${head()}${body}</div>` + foot('back', '今日やることに戻る', true);
}
// 同意ずみの追加の中身を直す: 前の品目で新しい下書きを作り、署名をもらい直す(窓口は前の同意の記録を取り消しにする)
function fixItem(t) {
  const it = tsItems().find(z => z.t === t); if (!it) return;
  if (!me().name) { needName = true; return renderDocs(); }
  if (tsDraft() && !confirm('書きかけの追加があります。消して、こちらを直しますか')) return;
  const a = it.local, ag = it.ag || {}, src = a ? a.lines : ag.lines || [], dc = a ? a.discount : ag.discount || {};
  const d = newDraft('tsuika');
  d.x.mode = 'paid'; d.x.unit = NU() > 1 ? String(+it.unit || 0) : 0; d.x.replaces = it.t; d.more = true; d.email = (a && a.email) || C.email || '';
  d.x.lines = src.map(l => l.kind === 'free' ? { kind: 'free', name: l.name, amount: l.amount == null ? '' : l.amount, why: l.why || '', photo: '' } : { kind: 'list', id: l.id, qty: +l.qty || 1, unitPrice: (priceOf(l.id) || {}).price == null && l.unitPrice != null ? l.unitPrice : '', why: l.why || '', dup: !!l.dup });
  d.x.discount = { amount: +dc.amount ? dc.amount : '', why: dc.why || '' };
  cur = d; saveDraft('tsuika', d); view = 'tsuika'; render(); window.scrollTo(0, 0);
}
function cancelItem() {
  const it = tsItems().find(z => z.t === cur.it); if (!it) return;
  if (!confirm('この追加を取りやめにして記録しますか(お客様にメールは出ません)')) return;
  const a = it.local, ag = it.ag || {}, at = new Date().toISOString();
  const d2 = { t: it.t, doc: 'tsuika', signedAt: (a && a.signedAt) || at, signer: a ? a.signer : '', signerName: a ? a.signerName : '', sign: a ? a.sign : '', email: (a && a.email) || C.email || '', more: a ? !!a.more : true, fix: a ? !!a.fix : false,
    x: { mode: 'cancel', cancelWhy: cur.x.cancelWhy.trim(), unit: +it.unit || 0, lines: a ? a.lines : ag.lines || [], discount: a ? a.discount : ag.discount || { amount: 0, why: '' }, priceVer: a ? a.priceVer : ag.priceVer || '', agreedAt: it.agreedAt || '', replaces: (a && a.replaces) || undefined } };
  if (!queue('tsuika', d2, { noDraft: true, amount: +it.total || 0 })) return;
  view = 'docs'; cur = null; render(); toast('取りやめを記録しました'); flush();
}
// 再訪: 「これで終わる」= たまった書類のメールを1通で送る合図(総括の決め12/16)
async function doOwari() {
  if (outbox().some(z => z.p === P)) { toast('送信待ちがあります。電波のある所で、先に送ってください'); return flush(); }
  if (!navigator.onLine) { toast('電波のある所で押してください'); return; }
  let r; try { r = await call({ a: 'owari', p: P, k: K, v: APP_VER }, 120000); } catch (e) { toast('窓口に届きません。もう一度押してください'); return; }
  if (!r || !r.ok) { toast((r && r.error) || '送れませんでした'); return; }
  ls.set('gs_owari_' + P, new Date().toISOString()); render(); toast(r.n ? '書類のメールを送りました' : '送るメールはありませんでした');
}
// 同意の署名をもらった追加を「同意ずみの一覧」へ移し、窓口へ同意の記録を送る(メールもPDFも出ない・お会計の時に同じ通し札で続きを送る)
function agreeToList(d) {
  const x = d.x, T = MONEY.tsuika.total(x), now = new Date().toISOString();
  const item = { t: d.t, unit: NU() > 1 ? +x.unit || 0 : 0, lines: JSON.parse(JSON.stringify(x.lines)), discount: Object.assign({}, x.discount), total: T, agreedAt: x.agreedAt || d.signedAt || now, by: me().name,
    signer: d.signer, signerName: d.signerName || '', sign: d.sign, signedAt: d.signedAt || x.agreedAt || now, email: d.email, emailEdited: !!d.emailEdited, priceVer: x.priceVer, more: !!d.more, fix: !!d.fix, replaces: x.replaces || '', savedAt: now };
  ls.set('gs_agreed_' + P, agreedLocal().filter(z => z.t !== d.t && z.t !== item.replaces).concat([item]));
  const rec = JSON.parse(JSON.stringify(d)); rec.x.mode = 'agreed'; rec.x.unit = item.unit; rec.x.agreedAt = item.agreedAt; rec.signedAt = item.signedAt;
  if (!queue('tsuika', rec, { noDraft: true, amount: T })) return false;
  ls.del(kd('tsuika'));
  return true;
}
// ①②の「なし」は、その場で記録する(あとで「直す」から「あり」にもできる)
function answerNone(doc) {
  if (!me().name) { needName = true; renderDocs(); const w = $('#who'); if (w) { w.scrollIntoView({ block: 'center' }); w.focus(); } return; }
  if (outbox().some(z => z.p === P && z.doc === doc)) { toast('この書類は送信待ちです。電波が戻ると送ります'); return; }
  const d = newDraft(doc); d.x.mode = 'none'; d.signedAt = new Date().toISOString(); if (recOf(doc)) d.fix = true;
  if (!queue(doc, d)) return;
  toast('「' + STEPNAME[doc] + ' なし」を記録しました'); render(); flush();
}

// お金の書類のボタン
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled || !cur || !cur.x) return;
  const a = b.dataset.act, d = cur, x = d.x, now = () => new Date().toISOString();
  const go = () => { saveDraft(d.doc, d); render(); };
  switch (a) {
    case 'setx': setPath(x, b.dataset.k, b.dataset.v); clearSignIfAny(); return go();
    case 'setp': setPath(d, b.dataset.p, b.dataset.v); clearSignIfAny(); return go();
    case 'pick': pickBase = b.dataset.b; pickQ = ''; return picker();
    case 'lfree': getPath(d, b.dataset.b).push({ kind: 'free', name: '', amount: '', why: '', photo: '' }); clearSignIfAny(); return go();
    case 'ldel': getPath(d, b.dataset.b).splice(+b.dataset.i, 1); clearSignIfAny(); return go();
    case 'lq': { const l = getPath(d, b.dataset.b); l.qty = Math.max(1, Math.min(99, (+l.qty || 1) + +b.dataset.d)); clearSignIfAny(); return go(); }
    case 'tsmode': x.mode = b.dataset.v; return go();
    case 'tsnone': x.mode = 'none'; d.signedAt = now(); return submit();
    case 'tsedit': clearSign(d); x.stage = 'edit'; x.agreedAt = ''; return go();
    case 'tsagree': { const T = MONEY.tsuika.total(x); if (T >= 100000 && !confirm('合計が10万円以上です。カスタマーに電話しましたか')) return; x.agreedAt = d.signedAt || now();
      if (!agreeToList(d)) return; view = 'docs'; cur = null; render(); window.scrollTo(0, 0); toast('同意をもらいました。作業のあと、③お会計へ'); flush(); return; }
    case 'tscancel': if (!confirm('この追加を取りやめにして記録しますか(お客様にメールは出ません)')) return; x.mode = 'cancel'; return submit();
    case 'hksigned': x.stage = 'signed'; view = 'henkin'; return go();
    case 'hkhand': x.handedAt = now(); x.stage = 'receipt'; return go();
    case 'kadd': x.units.push(MONEY.kaitori.unit()); return go();
    case 'kdel': x.units.splice(+b.dataset.i, 1); return go();
    case 'kunread': x.units[+b.dataset.i].model = '読めない'; return go();
    case 'ktnone': x.mode = 'none'; d.signedAt = now(); return submit();
    case 'ktready': x.stage = 'ready'; saveDraft(d.doc, d); view = 'docs'; render(); window.scrollTo(0, 0); toast('入力しました。ご署名は③お会計で'); return;
    case 'mtab': x.tab = +b.dataset.i; return go();
    case 'mplan': x.plans.push({ name: ['A案', 'B案', 'C案'][x.plans.length], rooms: [MONEY.mitsumori.room()] }); x.tab = x.plans.length - 1; return go();
    case 'mcopy': { const p = JSON.parse(JSON.stringify(x.plans[x.tab || 0])); p.name = ['A案', 'B案', 'C案'][x.plans.length]; x.plans.push(p); x.tab = x.plans.length - 1; return go(); }
    case 'mpdel': if (!confirm('この案を消しますか')) return; x.plans.splice(x.tab || 0, 1); x.plans.forEach((p, i) => { p.name = ['A案', 'B案', 'C案'][i]; }); x.tab = 0; return go();
    case 'mroom': x.plans[x.tab || 0].rooms.push(MONEY.mitsumori.room()); return go();
    case 'mrdel': x.plans[x.tab || 0].rooms.splice(+b.dataset.i, 1); return go();
  }
});

// ───── 押した時 ─────
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
  const a = b.dataset.act, d = cur;
  if (a === 'open') return openDoc(b.dataset.doc);
  if (a === 'ans') return b.dataset.v === 'yes' ? openDoc(b.dataset.doc, { mode: b.dataset.doc === 'tsuika' ? 'paid' : 'buy' }) : answerNone(b.dataset.doc);
  if (a === 'more') return openDoc('tsuika', { more: true, mode: 'paid' });
  if (a === 'okaikei') return openOkaikei();
  if (a === 'owari') return doOwari();
  if (a === 'testreset') return doTestReset();
  if (a === 'tsitem') return openItem(b.dataset.t);
  if (a === 'tsfix') return fixItem(b.dataset.t);
  if (a === 'tsgo') { const g = goMap(); g[b.dataset.t] = new Date().toISOString(); ls.set('gs_go_' + P, g); return render(); }
  if (a === 'tscancel2') return cancelItem();
  if (a === 'tsrefund') { const it = tsItems().find(z => z.t === cur.it); return it ? openDoc('henkin', { refund: it }) : render(); }
  if (a === 'tsrefix') { const it = tsItems().find(z => z.t === cur.it); if (!it || !confirm('この追加(' + (it.no || '') + ')を訂正として作り直しますか')) return; if (tsDraft() && !confirm('書きかけの追加があります。消して、こちらを直しますか')) return; const dd = newDraft('tsuika'); dd.fix = true; dd.x.mode = 'paid'; dd.x.unit = NU() > 1 ? String(+it.unit || 0) : 0; cur = dd; saveDraft('tsuika', dd); view = 'tsuika'; return render(); }
  if (a === 'oksel') { d.x.sel[b.dataset.t] = b.dataset.v === '1'; saveDraft('okaikei', d); return render(); }
  if (a === 'okdefer') { const p = okParts(); ls.set('gs_defer_' + P, { at: new Date().toISOString(), ts: p.later.map(it => it.t) }); ls.del(kd('okaikei')); view = 'docs'; cur = null; render(); toast('今日はいただきません。同意ずみのまま残ります'); return; }
  if (a === 'nobi') return doNobi();
  if (a === 'ktopen') return openDoc('kaitori', { mode: 'buy' });
  if (a === 'cku') { const u = +b.dataset.u, us = d.units || []; d.units = us.indexOf(u) >= 0 ? us.filter(z => z !== u) : us.concat([u]).sort((p1, p2) => p1 - p2); clearSign(d); saveDraft('check', d); return render(); }
  if (a === 'okgo') { const p = okParts(); d.stage = 'cust'; d.x.snap = { T: p.T, K: p.K }; d.x.paidAt = new Date().toISOString(); d.x.help = ''; saveDraft('okaikei', d); render(); window.scrollTo(0, 0); return; }
  if (a === 'okback') { d.stage = 'staff'; saveDraft('okaikei', d); render(); return; }
  if (a === 'okhelp') { d.x.help = d.x.help === b.dataset.v ? '' : b.dataset.v; saveDraft('okaikei', d); return render(); }
  if (a === 'oksend') return okSubmit();
  if (a === 'okdropfix') { if (!confirm('直した中身を消して、前の書類のままにしますか')) return; ['tsuika', 'kaitori'].forEach(z => { const x = getDraft(z); if (x && x.fix && !x.queued) ls.del(kd(z)); }); ls.del(kd('okaikei')); view = 'docs'; return render(); }
  if (a === 'back') { view = 'docs'; return render(); }
  if (a === 'flush') return flush();
  if (a === 'ok' || a === 'ng') { const it = d.items[+b.dataset.i], v = a === 'ok'; if (it.ok !== v) clearSign(d); it.ok = v; if (v) it.why = ''; saveDraft('check', d); render(); if (!v) { const w = document.querySelector(`input.why[data-i="${b.dataset.i}"]`); w && w.focus(); } return; }
  if (a === 'qm' || a === 'qp') { const m = d.models[+b.dataset.i]; m.qty = Math.max(0, Math.min(99, m.qty + (a === 'qp' ? 1 : -1))); if (m.qty === m.orig) m.why = ''; clearSign(d); saveDraft('juryo', d); return render(); }
  if (a === 'tocust') { view = 'cust'; render(); window.scrollTo(0, 0); return; }
  if (a === 'edit') { view = d.doc; render(); return; }
  if (a === 'signer') { d.signer = b.dataset.v; saveDraft(d.doc, d); return render(); }
  if (a === 'nosignmenu') { d.noSignMenu = !d.noSignMenu; saveDraft(d.doc, d); return render(); }
  if (a === 'nosign') { d.signer = b.dataset.v; d.sign = ''; d.strokes = []; d.noSignMenu = false; saveDraft(d.doc, d); return render(); }
  if (a === 'sign') return signPad();
  if (a === 'mailedit') { d.editMail = true; saveDraft(d.doc, d); render(); const m = $('#mail'); m && m.focus(); return; }
  if (a === 'nomail') { if (!confirm('メールが無いお客様ですか(控えはカスタマーが郵送します)')) return; d.noMail = true; saveDraft(d.doc, d); return render(); }
  if (a === 'mailyes') { d.noMail = false; saveDraft(d.doc, d); return render(); }
  if (a === 'submit') return submit();
  if (a === 'fix' || a === 'drop' || a === 'again') {
    const list = outbox(), i = list.findIndex(x => x.t === b.dataset.t); if (i < 0) return;
    if (a === 'drop') { if (!confirm('この書類を送らずに消しますか(元には戻せません)')) return; ls.del(kd(list[i].doc)); list.splice(i, 1); }
    else { if (a === 'fix') list[i].body.fix = true; delete list[i].hold; delete list[i].msg; }
    setOut(list); render(); return flush();
  }
});
// 送った直後の画面: すぐ「お預かりしました」を出す。書類は端末の送信待ちに入っているので、窓口の返事(8〜11秒)を待たずに次へ進める
// (12/18 嵐さん「最後の送信に時間かかりすぎる」)。返事が来たら、まだこの画面を見ている時だけ「受け付けました」と番号に書きかえる
function pendingScreen(tok, next) {
  app.innerHTML = `<div class="view center" data-wait="${esc(tok)}"><h1 class="title">${navigator.onLine ? 'お預かりしました' : '送信待ちに入れました'}</h1><p class="muted">${navigator.onLine ? '送信は自動で続きます。この画面を閉じても、次へ進んでも大丈夫です。' : '電波が戻ると送ります。お客様には「控えのPDFがメールで届きます」とお伝えください。'}</p>${next ? `<p class="muted">${esc(next)}</p>` : ''}<button class="btn ghost" data-act="back">今日やることへ</button></div>`;
}
const stillWaiting = tok => !!app.querySelector('[data-wait="' + (window.CSS && CSS.escape ? CSS.escape(tok) : tok) + '"]');
function submit() {
  if (busy) return; busy = true; // 2度押しを防ぐ(窓口でも通し札で1回だけ)
  const d = cur;
  if (!d.signedAt) d.signedAt = new Date().toISOString();
  if (!queue(d.doc, d)) { busy = false; return; }
  view = 'docs'; cur = null;
  pendingScreen(d.t);
  busy = false;
  flush().then(() => {
    if (!stillWaiting(d.t)) return; // もう次へ進んだ
    const sent = ls.get('gs_done_' + P, []).filter(x => x.doc === d.doc).slice(-1)[0];
    if (sent && !outbox().some(x => x.t === d.t)) {
      const rec = sent.mail === 'なし', cw = sent.mail === 'カスタマー待ち', bw = sent.mail === 'まとめ待ち';
      app.innerHTML = `<div class="view center"><h1 class="title">${rec ? '記録しました' : '受け付けました'}</h1><p>${esc(sent.no)}</p><p class="muted">${rec ? 'メールは出ません。' : bw ? '控えのPDFは、作業完了チェック表といっしょに1通のメールで届きます(チェック表が無い時は2時間後に届きます)。' : cw ? '金額が空の行があるので、カスタマーが金額を入れてからお客様へ送ります。' : d.noMail ? 'メールが無いので、控えはカスタマーから郵送します。' : '控えのPDFは、このあと数分(遅くとも10分ほど)でメールに届きます。届かない時は、迷惑メールのフォルダもご覧ください。'}</p><button class="btn ghost" data-act="back">今日やることへ</button></div>`;
    } else if (outbox().some(x => x.t === d.t && !x.hold)) {
      app.innerHTML = `<div class="view center"><h1 class="title">送信待ちに入れました</h1><p class="muted">電波が戻ると送ります。お客様には「控えのPDFがメールで届きます」とお伝えください。</p><p class="small muted">Notionで「完了」を押す前に、電波のある所でこの画面を開いて、送信待ちが無い事を見てください。</p><button class="btn ghost" data-act="back">今日やることへ</button></div>`;
    } else render();
  });
}

// ───── Safari・Chrome で開き直す逃げ道 ─────
// 12/16〜 ゲスト×iPhoneのNotionアプリで写真が開けない不具合あり(Notion連携の見立て)。Notionの中で開けない・電波なしで覚えが効かない時の逃げ道
const UA = navigator.userAgent || '';
const isIOS = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(UA);
// アプリの中の画面(Notionなど)の見分け: iPhoneで「Safari/」が無い・名前に Notion がある・Androidの wv
const inApp = () => /Notion/i.test(UA) || (isIOS && !/Safari\//.test(UA)) || (isAndroid && /; wv\)/.test(UA)) || !('serviceWorker' in navigator);
function outLink() {
  const u = location.href;
  if (isIOS) return 'x-safari-' + u; // iOS 17 から Safari で開く印
  if (isAndroid) return 'intent://' + u.replace(/^https?:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end';
  return u;
}
function escapeHtmlBlock(strong) {
  const name = isAndroid ? 'Chrome' : 'Safari';
  return `<div class="card ${strong ? 'warn' : ''} escape"><p>${strong ? 'Notionの中では、うまく開けない事があります。' : ''}開けない・電波の弱い所で使う時は、${name}で開いてください。</p>
    <div class="btns"><a class="btn ghost" href="${esc(outLink())}">${name}で開く</a><button class="btn ghost" data-act="copylink">リンクをコピー</button></div>
    <p class="small muted">うまく行かない時: リンクをコピーして、${name}のアドレスの欄に貼ります。</p></div>`;
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act="copylink"]'); if (!b) return;
  const u = location.href, done = () => toast('リンクをコピーしました。' + (isAndroid ? 'Chrome' : 'Safari') + 'に貼ってください');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(u).then(done, () => prompt('このリンクをコピーしてください', u));
  else prompt('このリンクをコピーしてください', u);
});

// ───── 小物 ─────
let tt;
function hideToast() { const el = $('#toast'); if (el) el.className = ''; clearTimeout(tt); }
function toast(t) { let el = $('#toast'); if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); } el.textContent = t; el.className = 'show'; clearTimeout(tt); tt = setTimeout(() => { el.className = ''; }, 3200); }
function bar(t, b, fn) { let el = $('#vbar'); if (!el) { el = document.createElement('div'); el.id = 'vbar'; document.body.appendChild(el); } el.innerHTML = `<span>${esc(t)}</span><button>${esc(b)}</button>`; el.hidden = false; el.querySelector('button').onclick = fn; }
window.addEventListener('error', e => { try { const l = ls.get('gs_err', []); l.push(String(e.message).slice(0, 120)); ls.set('gs_err', l.slice(-5)); } catch (x) {} });
start();
})();
