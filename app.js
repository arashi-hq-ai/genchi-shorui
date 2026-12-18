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
  const nb = tmp.querySelector('.foot .btn'), ob = real.querySelector('.foot .btn');
  if (nb && ob) { ob.disabled = nb.disabled; ob.textContent = nb.textContent; }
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
        const done = ls.get('gs_done_' + it.p, []); done.push({ doc: it.doc, no: r.no, at: new Date().toISOString(), mail: r.mail, test: r.test, mode: it.mode, amount: it.amount, n: it.n });
        ls.set('gs_done_' + it.p, done.slice(-20));
        ls.del('gs_draft_' + it.p + '_' + it.doc);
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
function queue(doc, d) {
  const body = {
    p: P, k: K, t: d.t, doc: doc, staff: me().name, dev: dev, signedAt: d.signedAt,
    items: d.items, note: d.note, models: d.models,
    signer: { role: d.signer, name: d.signerName || '', why: d.signerWhy || '' }, sign: d.sign || '',
    email: d.email, emailEdited: !!d.emailEdited, noMail: !!d.noMail, fix: !!d.fix, more: !!d.more,
    x: d.x ? JSON.parse(JSON.stringify(d.x)) : undefined // お金の書類の中身(窓口が計算し直す)
  };
  const list = outbox().filter(x => x.t !== d.t);
  const mode = d.x && d.x.mode, amount = mode === 'none' ? 0 : doc === 'tsuika' ? MONEY.tsuika.total(d.x) : doc === 'kaitori' ? kaitoriTotalOf(d.x) : doc === 'henkin' ? +d.x.amount || 0 : '';
  list.push({ t: d.t, p: P, doc: doc, label: label(), at: new Date().toISOString(), body: body, mode: mode, amount: amount, n: doc === 'kaitori' && d.x ? d.x.units.length : '' });
  if (!setOut(list)) { alert('スマホの空きが足りず、送信待ちに入れられませんでした。予備の紙で書いてください。'); return false; }
  d.queued = true; saveDraft(doc, d);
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
  if (!recent && !made.some(m => m.doc === 'tsuika' || m.doc === 'henkin')) ls.del('gs_owari_' + P);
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
  const s = ds.filter(d => d === 'tsuika' || d === 'kaitori');
  if (s.length) s.push('okaikei');
  if (ds.indexOf('check') >= 0) s.push('check'); else if (s.length) s.push('owari');
  return s;
}
const atMs = v => { const t = /T/.test(v || '') ? new Date(v) : new Date(String(v || '').replace(' ', 'T') + '+09:00'); return isNaN(t) ? 0 : t.getTime(); };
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
  const ss = steps(), t = ss.indexOf('tsuika') >= 0 ? stOf('tsuika') : { k: 'none' }, k = ss.indexOf('kaitori') >= 0 ? stOf('kaitori') : { k: 'none' };
  if (ANSWERED.indexOf(t.k) < 0 || ANSWERED.indexOf(k.k) < 0) return { k: 'locked' };
  const p = okParts();
  if (p.t || p.k) { const od = getDraft('okaikei'); return { k: od && od.stage === 'cust' ? 'draft' : 'open', p: p }; }
  const last = okRecs().slice(-1)[0];
  return last ? { k: 'done', r: last } : { k: 'none' };
}
function stepSt(step) {
  if (step === 'okaikei') return okaikeiSt();
  if (step === 'owari') return ls.get('gs_owari_' + P, '') ? { k: 'done' } : { k: 'todo' };
  return stOf(step);
}
const isDoneSt = (step, st) => step === 'tsuika' || step === 'kaitori' ? ANSWERED.indexOf(st.k) >= 0 : ['done', 'none', 'wait'].indexOf(st.k) >= 0;
function renderDocs() {
  view = 'docs'; cur = null;
  const ob = outbox().filter(x => x.p === P);
  let body = '';
  if (!C.write) body += `<div class="card"><p>${esc(C.why || 'この案件では書けません')}</p></div>`;
  else if (!C.docs.length) body += `<div class="card"><p>この案件で画面から書く書類は、まだありません。</p></div>`;
  if (!C.write || !C.docs.length) { app.innerHTML = `<div class="view">${head()}${body}${escapeHtmlBlock(inApp())}</div>`; return; }
  const ss = steps(), sts = ss.map(stepSt), done = ss.map((s, i) => isDoneSt(s, sts[i]));
  const nextI = done.indexOf(false), all = nextI < 0;
  if (all && !ob.length && fresh) return renderFinish(ss, sts); // 端末が覚えていた古い中身では「全部終わり」を出さない(12/18 嵐さんの試しの前に、前の試しの「全部終わり」が出た)
  if (fresh && !(C.staff || []).length) body += `<div class="card warn"><p>この案件の「担当」が空です。先にNotionで担当に自分を入れてください。</p></div>`;
  body += personHtml();
  const nDone = done.filter(Boolean).length;
  body += `<div class="list-heading"><h2>今日やること(上から順に)</h2><p class="progress">${nDone ? ss.length + 'つのうち' + nDone + 'つ終わり' : ss.length + 'つ・まだ始めていません'}</p></div><ol class="steps">`
    + ss.map((s, i) => stepHtml(s, sts[i], i, i === nextI, i > nextI && !done[i] && !((s === 'tsuika' || s === 'kaitori') && sts[i].k === 'todo'))).join('') + `</ol>`;
  if ((C.docs || []).indexOf('henkin') >= 0) body += `<div class="refund"><button class="text-button" data-act="open" data-doc="henkin">返金がある時はこちら</button></div>${stOf('henkin').k !== 'todo' ? `<p class="small muted">返金: ${esc(stLabel('henkin', stOf('henkin')))}</p>` : ''}`;
  body += testResetHtml() + escapeHtmlBlock(inApp());
  app.innerHTML = `<div class="view">${head()}${body}</div>` + homeFoot(ss[nextI], sts[nextI]);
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
  if (st.k === 'wait') return '送信待ち(電波が戻ると送ります)';
  if (st.k === 'hold') return '送れていません';
  if (st.k === 'draft') return '書きかけ';
  if (st.k === 'none') return step === 'okaikei' ? 'お金のやり取りなし' : 'なし';
  if (st.k === 'cancel') return '取りやめ(現金なし・カスタマーへ)';
  if (st.k === 'agreed') return '同意ずみ' + a;
  if (st.k === 'ready') return '入力ずみ ' + st.n + '台' + a;
  if (st.k === 'done') {
    if (step === 'okaikei') { const r = st.r; return r.net > 0 ? (r.T && r.K ? '差額 ' : '') + yen(r.net) + ' を受け取りました' : r.net < 0 ? (r.T && r.K ? '差額 ' : '') + yen(-r.net) + ' をお渡ししました' : '現金のやり取りなし'; }
    if (step === 'owari') return 'メールを送りました';
    return '受け付けました' + (step === 'kaitori' && st.n ? ' ' + st.n + '台' : '') + a;
  }
  return '';
}
function stepHtml(s, st, i, isNext, future) {
  const cls = 'step' + (isNext ? ' current' : '') + (future ? ' future' : '');
  let h = `<li class="${cls}">${isNext ? '<span class="next">次はここ</span>' : ''}<h3 class="step-title"><span class="number">${i + 1}</span>${esc(STEPNAME[s])}</h3>`;
  const fixBtn = s === 'okaikei' || s === 'owari' ? '' : `<button class="text-button change" data-act="open" data-doc="${s}">直す</button>`;
  if ((s === 'tsuika' || s === 'kaitori') && st.k === 'todo') {
    h += `<p class="step-hint">${esc(STEPHINT[s])}</p><div class="choices"><button class="choice" data-act="ans" data-doc="${s}" data-v="yes">ある</button><button class="choice" data-act="ans" data-doc="${s}" data-v="no">なし</button></div>`;
  } else if (s === 'okaikei' && (st.k === 'open' || st.k === 'draft')) {
    const p = st.p, td = getDraft('tsuika'), waitWork = p.t;
    h += `<p class="step-hint">${waitWork ? '作業が終わってから' : '買取の現金を渡す時に'}${p.k ? '・買取のご署名もここで' : ''}</p><p class="step-amount">${p.net > 0 ? (p.t && p.k ? '差額 ' : '') + yen(p.net) + ' を受け取る' : p.net < 0 ? (p.t && p.k ? '差額 ' : '') + yen(-p.net) + ' を渡す' : '現金のやり取りなし'}</p>`;
  } else if (st.k === 'todo' || st.k === 'locked') {
    h += `<p class="step-hint">${esc(STEPHINT[s])}</p>`;
  } else {
    const okish = ['done', 'none', 'cancel', 'agreed', 'ready'].indexOf(st.k) >= 0;
    h += `<div class="status-row"><p class="result ${okish ? '' : st.k === 'draft' ? 'todo' : 'wait'}">${okish ? '<span class="check" aria-hidden="true"></span>' : ''}<span>${esc(stLabel(s, st))}${st.no ? ` <small>${esc(st.no)}</small>` : ''}</span></p>${fixBtn}</div>`;
    if (s === 'kaitori' && st.k === 'ready') h += `<p class="calc-note">ご署名は③のお会計の時に(タッチペン)</p>`;
    if (s === 'okaikei' && st.k === 'done' && st.r.T && st.r.K) h += `<p class="calc-note money-n">${yen(st.r.T)} − ${yen(st.r.K)}</p>`;
    if (s === 'tsuika' && st.k === 'done') h += `<button class="text-button more" data-act="more">もう1つ追加する</button>`;
    if (st.k === 'hold' && st.q) h += holdHtml(st.q);
  }
  return h + '</li>';
}
function homeFoot(s, st) {
  if (!s) return foot('back', 'この案件の送信待ちを送っています', false);
  if (s === 'tsuika' || s === 'kaitori') {
    if (st.k === 'todo') return foot('', CIRC[steps().indexOf(s)] + ' の ある・なし を押してください', false);
    return `<div class="foot"><button class="btn big" data-act="open" data-doc="${s}">${esc(STEPNAME[s])}の続きを書く</button></div>`;
  }
  if (s === 'okaikei') { if (st.k === 'locked') return foot('', '①② を先に終わらせてください', false); return foot('okaikei', st.k === 'draft' ? 'お会計の続き' : st.p.t ? '作業が終わった: お会計へ' : 'お会計へ', true); }
  if (s === 'owari') return foot('owari', 'これで終わる(メールを送る)', true);
  return `<div class="foot"><button class="btn big" data-act="open" data-doc="${s}">${esc(STEPNAME[s])}を書く</button></div>`;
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
  const mail = ss.some((s, i) => ['check', 'juryo', 'mitsumori', 'owari'].indexOf(s) >= 0 && sts[i].k === 'done');
  app.innerHTML = `<div class="view"><header class="finish-hero"><span class="check finish-check" aria-hidden="true"></span><h2>書類は全部終わりました</h2><p>${mail ? 'お客様へメールを送りました' : '記録しました'}</p></header>
    <div style="margin-top:20px">${head()}${personHtml()}</div><ol class="finish-results">${ss.map((s, i) => `<li><button class="finish-edit" ${s === 'okaikei' || s === 'owari' ? 'disabled' : `data-act="open" data-doc="${s}"`}><span class="number">${i + 1}</span><span>${esc(STEPNAME[s])}</span><span class="finish-value">${esc(stLabel(s, sts[i]))}</span><span class="check" aria-hidden="true"></span></button></li>`).join('')}</ol>
    ${(C.docs || []).indexOf('henkin') >= 0 ? `<div class="refund"><button class="text-button" data-act="open" data-doc="henkin">返金がある時はこちら</button></div>` : ''}
    <p class="small muted">送ったメールが届かない時は、お客様に迷惑メールのフォルダも見てもらってください。直す時は、上の行を押します。</p>${testResetHtml()}${escapeHtmlBlock(inApp())}</div>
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
  if (outbox().some(x => x.p === P && x.doc === doc)) { toast('この書類は送信待ちです。電波が戻ると送ります'); return; }
  const others = outbox().filter(x => x.p !== P);
  if (others.length && !confirm('ほかの案件(' + others.map(x => x.label).join('・') + ')の送信待ちが残っています。このまま書きますか')) return;
  const sent = (C.made || []).filter(x => x.doc === doc).concat(ls.get('gs_done_' + P, []).filter(x => x.doc === doc));
  let d = getDraft(doc);
  if (!d && preset.more) { d = newDraft(doc); d.more = true; } // もう1つ追加する(訂正ではない2つ目の書類・場面10)
  if (!d) {
    if (sent.length && !confirm('この案件には、もう' + DOCNAME[doc] + 'があります(' + uniq(sent.map(x => x.no)).join('・') + ')。訂正として作り直しますか')) return;
    d = newDraft(doc); if (sent.length) d.fix = true;
  }
  if (preset.mode && d.x && !d.x.mode) d.x.mode = preset.mode;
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
  app.innerHTML = `<div class="view">${head()}${topBar(d)}
    <h1 class="title">作業完了チェック表</h1><p class="muted small">10項目を1つずつ押してください。できなかった項目は理由を書きます。</p>
    <div class="items">${items}</div>
    <section class="sec"><h2 class="h2">連絡事項・特記事項(あれば)</h2><textarea id="note" rows="3" placeholder="例 室外機の台は前の物を使いました">${esc(d.note)}</textarea></section>
    <div class="foot"><button class="btn big" data-act="tocust" ${left ? 'disabled' : ''}>${left ? 'あと ' + left + '項目' : 'お客様に見せる画面へ'}</button></div></div>`;
  $('#note').oninput = e => { d.note = e.target.value; clearSign(d); saveDraft('check', d); };
  document.querySelectorAll('input.why').forEach(el => { el.oninput = e => { d.items[+el.dataset.i].why = e.target.value; clearSign(d); saveDraft('check', d); const btn = document.querySelector('[data-act="tocust"]'); const l = d.items.filter(x => x.ok === null || (x.ok === false && !x.why.trim())).length; btn.disabled = !!l; btn.textContent = l ? 'あと ' + l + '項目' : 'お客様に見せる画面へ'; }; });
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
    <div class="foot"><button class="btn big" data-act="tocust" ${left ? 'disabled' : ''}>お客様に見せる画面へ</button></div></div>`;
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
    <h1 class="title big">${doc === 'check' ? '作業完了のご確認' : '受領書'}</h1>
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
    <div class="foot"><button class="btn big" data-act="submit" ${ready ? '' : 'disabled'}>${ready ? '確認して送る' : 'ご署名をお願いいたします'}</button></div></div>`;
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
const foot = (act, label, ok) => `<div class="foot"><button class="btn big" data-act="${act}" ${ok ? '' : 'disabled'}>${esc(label)}</button></div>`;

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
    init: () => ({ mode: '', lines: [], discount: { amount: '', why: '' }, priceVer: C.priceVer || '', stage: 'edit', received: '', addressee: C.name || '', addresseeEdited: false, cancelWhy: '', agreedAt: '', shown: false, now: false }),
    total: x => linesTotal(x.lines) - (+x.discount.amount || 0),
    edit() {
      const d = cur, x = d.x, T = MONEY.tsuika.total(x);
      let body = topBar(d) + `<h1 class="title">追加費用</h1>`;
      if (x.stage === 'pay' || x.stage === 'receipt') x.stage = 'agreed'; // 前の版の下書き
      if (x.stage === 'agreed') {
        body += `<div class="card"><p><b>お客様の同意をもらいました</b>(${esc(String(x.agreedAt).slice(11, 16))})。追加の作業をしてください。</p><p>合計 <b>${yen(T)}</b>(税込)</p></div>
          <div class="btns"><button class="btn ghost" data-act="tsedit">中身を直す(署名はやり直し)</button></div>
          <section class="sec"><h2 class="h2">現金が無い・足りないお客様</h2><p class="small muted">カスタマーへ電話してください。カスタマーが請求のリンクを送ります。ここは「取りやめ」で閉じます。</p>${inp('x.cancelWhy', x.cancelWhy, { ph: '取りやめの理由(必ず)', keep: 1, re: 1 })}<div class="btns"><button class="btn ghost" data-act="tscancel" ${x.cancelWhy.trim() ? '' : 'disabled'}>取りやめ(現金なし・カスタマーへ)</button></div></section>`
          + foot('back', '今日やることに戻る(お金は③お会計で)', true);
      } else {
        body += `<div class="chips"><button data-act="tsmode" data-v="none" class="${x.mode === 'none' ? 'sel' : ''}">追加なし</button><button data-act="tsmode" data-v="paid" class="${x.mode === 'paid' ? 'sel' : ''}">追加あり</button></div>`;
        if (x.mode === 'none') body += `<p class="muted small">「追加なし」を記録します(あとで「追加あり」にもできます)。</p>` + foot('tsnone', '追加なしで記録する', true);
        if (x.mode === 'paid') {
          const errs = x.lines.filter(l => lineErr(l, false)).length, dmax = C.discountMax || 0, da = +x.discount.amount || 0;
          body += `<section class="sec"><h2 class="h2">追加の品目</h2><div class="items">${linesHtml('x.lines', x.lines, false)}</div></section>
            <section class="sec"><h2 class="h2">値引き</h2>${dmax ? `${inp('x.discount.amount', x.discount.amount, { numeric: 1, re: 1, ph: '値引きの額(' + yen(dmax) + 'まで)' })}${da ? inp('x.discount.why', x.discount.why, { ph: '値引きの理由(必ず)' }) : ''}${da > dmax ? `<p class="field-err">${yen(dmax)}までです。超える時はカスタマーへ電話</p>` : ''}` : '<p class="small muted">値引きの上限が決まるまで使えません。値引きを頼まれたらカスタマーへ電話してください。</p>'}</section>
            <div class="total"><span>合計(税込)</span><b>${yen(T)}</b><small>うち消費税 ${yen(taxIn(T))}</small></div>`;
          const ok = x.lines.length && !errs && da <= dmax && (!da || x.discount.why.trim()) && T >= 0;
          body += foot('tocust', ok ? 'お客様に見せる画面へ(作業の前に)' : x.lines.length ? 'たりない所があります' : '品目を足してください', ok);
        }
      }
      app.innerHTML = `<div class="view">${head()}${body}</div>`;
    },
    cust() {
      const d = cur, x = d.x, T = MONEY.tsuika.total(x), ok = signOk(d) && mailOk(d);
      app.innerHTML = custTop('追加工事のご確認', d) + `<p>作業の前に、追加工事の内容と金額をご確認くださいますようお願いいたします。</p>${sumLines(x.lines, x.discount)}
        <div class="total"><span>合計(税込)</span><b>${yen(T)}</b><small>うち消費税 ${yen(taxIn(T))}・お支払いは現金にてお願いいたします</small></div>
        <p class="agree">説明を受け、上記の内容と金額で工事を依頼します。</p><p class="small muted">お支払いは、作業後のお会計にてお願いいたします。${(C.docs || []).indexOf('kaitori') >= 0 ? '古いエアコンの買取がある場合は、買取代金を差し引いた額を頂戴いたします。' : ''}</p>${custMail(d)}${custSign(d, ['ご本人(ご注文の方)', 'ご家族', 'お住まいの方(入居者)', 'その他'])}</div>` + foot('tsagree', ok ? '同意して署名しました' : custNeed(d, 1), ok);
      bindMail(d);
    },
  },
  // ── 返金(何の返金か・金額 → お客様が受け取りの署名 → 現金を渡す → 送る) ──
  henkin: {
    init: () => ({ reason: '', memo: '', amount: '', called: false, stage: 'edit', handedAt: '', shown: false, now: false }),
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
  const td = getDraft('tsuika'), kd_ = getDraft('kaitori');
  const t = td && !td.queued && td.x && td.x.mode === 'paid' && td.x.stage === 'agreed' ? td : null;
  const k = kd_ && !kd_.queued && kd_.x && kd_.x.mode === 'buy' && kd_.x.stage === 'ready' && MONEY.kaitori.ready(kd_.x) ? kd_ : null;
  const T = t ? MONEY.tsuika.total(t.x) : 0, K = k ? kaitoriTotalOf(k.x) : 0;
  // お会計のあとで、もう現金を受け渡した追加・買取を「直す」(訂正)時は、差の現金を画面ではまだ扱わない(全額をもう一度受け渡す間違いを防ぐ)
  const paidBefore = doc => { const r = recOf(doc); return r && (r.mode === 'paid' || r.mode === 'buy'); };
  const blockFix = !!((t && t.fix && paidBefore('tsuika')) || (k && k.fix && paidBefore('kaitori')));
  return { t: t, k: k, T: T, K: K, net: T - K, off: Math.min(T, K), blockFix: blockFix };
}
const consentText = (K, off) => '買取代金 ' + yen(K) + (off < K ? ' のうち ' + yen(off) : '') + ' を、株式会社AiCONの追加工事代に充てることに同意します。';
function openOkaikei() {
  if (!me().name) { needName = true; renderDocs(); return; }
  const p = okParts(); if (!p.t && !p.k) { toast('お会計する物がありません'); return; }
  let d = getDraft('okaikei');
  if (!d) { d = { t: uid(), doc: 'okaikei', stage: 'staff', x: { shown: false, now: false, pen: false, paidAt: '', snap: null }, signer: 'ご本人', sign: '', strokes: [], email: (p.t && p.t.email) || (p.k && p.k.email) || C.email || '', marked: false }; }
  cur = d; saveDraft('okaikei', d); view = 'okaikei'; render(); window.scrollTo(0, 0);
}
function renderOkaikei() {
  const d = cur, x = d.x, p = okParts(), t = p.t, k = p.k;
  if (!t && !k) { ls.del(kd('okaikei')); view = 'docs'; return renderDocs(); }
  // お客様に見せたあとで追加・買取の中身が変わった → 施工者の画面からやり直す
  if (d.stage === 'cust' && x.snap && (x.snap.T !== p.T || x.snap.K !== p.K)) { d.stage = 'staff'; d.sign = ''; d.strokes = []; x.shown = false; x.pen = false; saveDraft('okaikei', d); toast('追加か買取の中身が変わったので、お会計をやり直します'); }
  const units = k ? k.x.units.length : 0;
  if (p.blockFix) {
    app.innerHTML = `<div class="view">${head()}<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button></div><h1 class="title">お会計</h1>
      <div class="card warn"><p><b>お会計のあとで、追加か買取の中身を直しています。</b></p><p>前の書類で、お金はもう受け渡してあります。差の現金の受け渡しは、画面ではまだ受けません。カスタマーへ電話してください。</p></div>
      <div class="btns"><button class="btn ghost" data-act="okdropfix">直すのをやめる(前の書類のまま)</button></div></div>` + foot('', 'カスタマーへ電話してください', false);
    return;
  }
  if (d.stage !== 'cust') {
    const rowT = t ? `<tr><th>受け取る</th><td>追加の工事代<span class="company">株式会社AiCON</span></td><td class="amount">${k && p.net < 0 ? '− ' : ''}${yen(p.T)}</td></tr>` : '';
    const rowK = k ? `<tr><th>渡す</th><td>買取 ${units}台<span class="company">株式会社AR</span></td><td class="amount">${t && p.net >= 0 ? '− ' : ''}${yen(p.K)}</td></tr>` : '';
    const netLabel = p.net > 0 ? 'お客様から受け取る(現金)' : p.net < 0 ? 'お客様に渡す(現金)' : '現金のやり取りはありません';
    const btn = p.net > 0 ? yen(p.net) + ' を受け取りました' : p.net < 0 ? yen(-p.net) + ' をお渡ししました' : '現金のやり取りなしで進む';
    app.innerHTML = `<div class="view">${head()}<div class="bar-top"><button class="link" data-act="back">‹ 今日やること</button></div><h1 class="title">お会計</h1>
      <section class="settlement" aria-label="お会計の計算"><table class="ledger"><tbody>${p.net >= 0 ? rowT + rowK : rowK + rowT}</tbody></table>
        <div class="net"><h3>${netLabel}</h3><p class="amount">${yen(Math.abs(p.net))}</p></div></section>
      <p class="document-note">${t && k ? `書類は全額のまま別々に作ります(${p.net >= 0 ? `領収書 ${yen(p.T)}・買取 ${yen(p.K)}` : `買取 ${yen(p.K)}・領収書 ${yen(p.T)}`})。` : ''}${k ? '次の画面で、売る方にタッチペンでご署名をいただきます。' : '次の画面を、お客様に見せます。'}</p>
      ${t ? `<section class="sec"><h2 class="h2">領収書の宛名</h2><input id="okaddr" value="${esc(t.x.addressee || '')}" aria-label="領収書の宛名"></section>` : ''}
      <div class="help-links">${p.net >= 0 && t ? '<button class="text-button" data-act="okhelp" data-v="nocash">現金が無い・足りないお客様</button><button class="text-button" data-act="okhelp" data-v="diff">額が違う・おつりが無い</button>' : '<button class="text-button" data-act="okhelp" data-v="nogive">渡す現金が無い</button><button class="text-button" data-act="okhelp" data-v="diff">額が違う</button>'}</div>
      ${x.help === 'nocash' ? `<div class="card warn"><p>カスタマーへ電話してください。カスタマーが請求のリンクを送ります。追加は「取りやめ」で閉じます${k ? '(買取はそのまま進め、買取の全額を現金でお渡しします)' : ''}。</p><div class="btns"><button class="btn ghost" data-act="open" data-doc="tsuika">追加を取りやめにする</button></div></div>` : ''}
      ${x.help === 'diff' ? '<div class="card warn"><p>お金を受け渡す前に、カスタマーへ電話してください。額はこの画面で変えられません。</p></div>' : ''}
      ${x.help === 'nogive' ? '<div class="card warn"><p>カスタマーへ電話してください。決まるまで、お会計は終わりません。</p></div>' : ''}
      </div>` + foot('okgo', btn, true);
    const ad = $('#okaddr'); if (ad) ad.oninput = () => { t.x.addressee = ad.value; t.x.addresseeEdited = ad.value !== (C.name || ''); saveDraft('tsuika', t); };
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
  const paperT = t ? `<section class="paper"><h3>領収書</h3><p class="to">${esc(t.x.addressee || '')} 様</p><p class="paper-amount">${yen(p.T)}</p><p class="tax">(税込・うち消費税 ${yen(taxIn(p.T))})</p>
      <p class="detail">但し エアコン追加工事代として</p><p class="detail">${k ? `内訳 現金 ${yen(p.T - p.off)}・買取代金との差し引き ${yen(p.off)}` : '現金にて領収いたしました'}</p><p class="detail">株式会社AiCON 担当 ${esc(me().name)}</p><p class="registration">AiCONは適格請求書発行事業者の登録をしておりません</p></section>` : '';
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
function okSubmit() {
  if (busy) return;
  const d = cur, x = d.x, p = okParts(), at = new Date().toISOString();
  if (!x.snap || x.snap.T !== p.T || x.snap.K !== p.K) { d.stage = 'staff'; saveDraft('okaikei', d); toast('中身が変わったので、お会計をやり直します'); return render(); }
  const rec = { id: d.t, tsuika: p.T, kaitori: p.K, net: p.net, at: at, paidAt: x.paidAt || at };
  if (p.t) { const t = p.t; t.x.received = p.T - p.off; t.x.shown = true; t.x.now = !!x.now; t.x.paidAt = rec.paidAt; t.x.okaikei = rec; if (p.k && p.off) t.x.consentSign = d.sign; t.email = d.email; t.emailEdited = d.email !== (C.email || ''); saveDraft('tsuika', t); if (!queue('tsuika', t)) return; }
  if (p.k) { const k = p.k; k.x.handedAt = rec.paidAt; k.x.pen = true; k.x.okaikei = rec; k.sign = d.sign; k.strokes = d.strokes; k.signAspect = d.signAspect; k.signer = 'ご本人'; k.signedAt = d.signedAt || at; k.marked = d.marked; k.email = d.email; k.emailEdited = d.email !== (C.email || ''); saveDraft('kaitori', k); if (!queue('kaitori', k)) return; }
  ls.set('gs_okaikei_' + P, okRecs().concat([{ at: at, T: p.T, K: p.K, net: p.net }]).slice(-10));
  ls.del(kd('okaikei'));
  view = 'docs'; cur = null;
  const nextStep = '次は' + (steps().indexOf('check') >= 0 ? '④作業完了チェック表' : '「これで終わる」') + 'です。';
  pendingScreen(d.t, nextStep);
  flush().then(() => { if (!stillWaiting(d.t)) return; const left = outbox().filter(z => z.p === P && !z.hold).length;
    app.innerHTML = `<div class="view center"><h1 class="title">${left ? '送信待ちに入れました' : '受け付けました'}</h1><p class="muted">${left ? '電波が戻ると送ります。' : 'お会計を記録しました。'}次は${steps().indexOf('check') >= 0 ? '④作業完了チェック表' : '「これで終わる」'}です。</p><button class="btn ghost" data-act="back">今日やることへ</button></div>`; });
}
// 再訪: 「これで終わる」= たまった書類のメールを1通で送る合図(総括の決め12/16)
async function doOwari() {
  if (outbox().some(z => z.p === P)) { toast('送信待ちがあります。電波のある所で、先に送ってください'); return flush(); }
  if (!navigator.onLine) { toast('電波のある所で押してください'); return; }
  let r; try { r = await call({ a: 'owari', p: P, k: K, v: APP_VER }, 120000); } catch (e) { toast('窓口に届きません。もう一度押してください'); return; }
  if (!r || !r.ok) { toast((r && r.error) || '送れませんでした'); return; }
  ls.set('gs_owari_' + P, new Date().toISOString()); render(); toast(r.n ? '書類のメールを送りました' : '送るメールはありませんでした');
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
    case 'tsagree': { const T = MONEY.tsuika.total(x); if (T >= 100000 && !confirm('合計が10万円以上です。カスタマーに電話しましたか')) return; x.agreedAt = d.signedAt || now(); x.stage = 'agreed'; saveDraft(d.doc, d); view = 'docs'; render(); window.scrollTo(0, 0); toast('同意をもらいました。作業のあと、③お会計へ'); return; }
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
