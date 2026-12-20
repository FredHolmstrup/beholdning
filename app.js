"use strict";
/* Min beholdning – simpel investeringsoversigt.
   Beholdningen (antal, købskurs osv.) ligger KUN i telefonens browser (localStorage).
   Kurser læses fra data/prices.json, som et GitHub-job opdaterer. */

const LS = { holdings: "pf.holdings.v1", manual: "pf.manual.v1", period: "pf.period.v1" };
const PERIODS = [["idag", "I dag"], ["1u", "1 uge"], ["1m", "1 md."], ["ytd", "ÅTD"], ["max", "Siden køb"]];
const MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];

const fmtKr = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
const fmtPct = new Intl.NumberFormat("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtNum = (n, d = 2) => new Intl.NumberFormat("da-DK", { minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
const kr = (n) => fmtKr.format(Math.round(n)) + " kr.";
const sgnKr = (n) => (n > 0.5 ? "+" : n < -0.5 ? "−" : "") + fmtKr.format(Math.abs(Math.round(n))) + " kr.";
const sgnPct = (n) => (n > 0.005 ? "+" : n < -0.005 ? "−" : "") + fmtPct.format(Math.abs(n)) + " %";
const cls = (n) => (n > 0.5 ? "pos" : n < -0.5 ? "neg" : "");
const fmtDate = (s) => { const [y, m, d] = s.split("-"); return `${+d}. ${MONTHS[m - 1]} ${y}`; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const perf = (pnl, pct) => `<span class="${cls(pnl)}">${sgnKr(pnl)} (${sgnPct(pct)})</span>`;

function load(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
function save(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; } }

function addDays(s, n) { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d) + n * 864e5).toISOString().slice(0, 10); }
function addMonths(s, n) { const [y, m, d] = s.split("-").map(Number); const dt = new Date(Date.UTC(y, m - 1, d)); dt.setUTCMonth(dt.getUTCMonth() + n); return dt.toISOString().slice(0, 10); }

/* ---------- tilstand ---------- */
const S = {
  holdings: null,            // {depots:[], purchases:[]}
  prices: null,              // indhold af data/prices.json
  manual: load(LS.manual, {}),
  period: load(LS.period, "idag"),
  fetchError: null,
  fetchedAt: 0,
};
const memo = new Map();
const invalidate = () => memo.clear();

function loadHoldings() {
  const h = load(LS.holdings, null);
  if (!h || !Array.isArray(h.purchases)) { S.holdings = null; return; }
  S.holdings = normalizeHoldings(h);
}
function normalizeHoldings(h) {
  const depots = Array.isArray(h.depots) ? h.depots.slice() : [];
  for (const p of h.purchases) if (!depots.some((d) => d.id === p.depot)) depots.push({ id: p.depot, name: p.depot });
  const purchases = h.purchases.map((p, i) => ({ ...p, id: i, label: p.label || "", fxExact: p.costDKK / (p.qty * p.price) }));
  return { depots, purchases };
}
function validateImport(txt) {
  let j;
  try { j = JSON.parse(txt); } catch { throw new Error("Teksten er ikke gyldig JSON."); }
  if (!j || !Array.isArray(j.purchases) || !j.purchases.length) throw new Error("Der mangler en liste kaldet 'purchases'.");
  j.purchases.forEach((p, i) => {
    const bad = (f) => { throw new Error(`Køb nr. ${i + 1}: feltet '${f}' mangler eller er forkert.`); };
    if (!p.depot) bad("depot");
    if (!/^[A-Z0-9]{12}$/.test(p.isin || "")) bad("isin");
    if (!p.name) bad("name");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date || "")) bad("date");
    if (!(p.qty > 0)) bad("qty");
    if (!/^[A-Z]{3}$/.test(p.currency || "")) bad("currency");
    if (!(p.price > 0)) bad("price");
    if (!(p.costDKK > 0)) bad("costDKK");
  });
  return j;
}

/* ---------- kursdata ---------- */
function idxAt(d, date) { let lo = 0, hi = d.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (d[m] <= date) { r = m; lo = m + 1; } else hi = m - 1; } return r; }

function series(isin) {
  const key = "s:" + isin;
  if (memo.has(key)) return memo.get(key);
  const p = S.prices && S.prices.symbols && S.prices.symbols[isin];
  let out;
  if (p && p.d && p.d.length) {
    out = { cur: p.currency, d: p.d, c: p.c, feed: true, symbol: p.symbol, t: p.t };
  } else {
    const pts = new Map(); let cur = "DKK";
    for (const h of S.holdings.purchases) if (h.isin === isin) { pts.set(h.date, h.price); cur = h.currency; }
    for (const m of S.manual[isin] || []) pts.set(m.d, m.p);
    const ds = [...pts.keys()].sort();
    out = { cur, d: ds, c: ds.map((d) => pts.get(d)), feed: false };
  }
  memo.set(key, out);
  return out;
}

function val(h, date) {
  const s = series(h.isin);
  const i = idxAt(s.d, date);
  const p = i >= 0 ? s.c[i] : h.price;
  let f = 1;
  if (s.cur !== "DKK") {
    const fs = S.prices && S.prices.fx && S.prices.fx[s.cur];
    const j = fs ? idxAt(fs.d, date) : -1;
    f = j >= 0 ? fs.c[j] : h.fxExact;
  }
  return h.qty * p * f;
}

function axisFor(H) {
  const set = new Set();
  for (const isin of new Set(H.map((h) => h.isin))) for (const d of series(isin).d) set.add(d);
  return [...set].sort();
}

function pointsFor(H, Sd, axis) {
  const minDate = H.reduce((m, h) => (h.date < m ? h.date : m), "9999-99-99");
  const start = Sd || minDate;
  const dates = axis.filter((d) => d >= start);
  const bases = H.map((h) => (Sd && h.date <= Sd ? val(h, Sd) : h.costDKK));
  const pts = dates.map((d) => { let y = 0; for (let i = 0; i < H.length; i++) if (H[i].date <= d) y += val(H[i], d) - bases[i]; return { d, y }; });
  return { pts, bases };
}

function compute(H, period) {
  const key = "c:" + period + ":" + H.map((h) => h.id).join(",");
  if (memo.has(key)) return memo.get(key);
  const axis = axisFor(H);
  let out = { value: 0, pnl: 0, pct: 0, pts: [], note: "", E: null };
  if (axis.length) {
    const E = axis[axis.length - 1];
    const lastLE = (t) => { let r = null; for (const d of axis) { if (d <= t) r = d; else break; } return r; };
    let Sd = null, chartSd;
    let note = "";
    if (period === "idag") { Sd = axis.length > 1 ? axis[axis.length - 2] : null; chartSd = axis.length > 5 ? axis[axis.length - 6] : Sd; note = "Grafen viser de seneste 5 handelsdage"; }
    else if (period === "1u") Sd = lastLE(addDays(E, -7));
    else if (period === "1m") Sd = lastLE(addMonths(E, -1));
    else if (period === "ytd") Sd = lastLE(`${+E.slice(0, 4) - 1}-12-31`);
    if (chartSd === undefined) chartSd = Sd;
    const head = pointsFor(H, Sd, axis);
    const chart = chartSd === Sd ? head : pointsFor(H, chartSd, axis);
    const live = H.filter((h) => h.date <= E);
    const value = live.reduce((a, h) => a + val(h, E), 0);
    const baseSum = live.reduce((a, h) => a + head.bases[H.indexOf(h)], 0);
    const pnl = head.pts.length ? head.pts[head.pts.length - 1].y : 0;
    out = { value, pnl, pct: baseSum ? (pnl / baseSum) * 100 : 0, pts: chart.pts, note, E };
  }
  memo.set(key, out);
  return out;
}

/* ---------- advarsler ---------- */
function warnings() {
  const w = [];
  if (S.fetchError) w.push("Kunne ikke hente kurser: " + S.fetchError + ". Viser de seneste kendte tal.");
  if (S.prices && S.prices.warnings) for (const x of S.prices.warnings) w.push(x);
  if (!S.holdings) return w;
  const names = new Map(S.holdings.purchases.map((h) => [h.isin, h.name]));
  let globalE = "";
  for (const isin of names.keys()) { const s = series(isin); if (s.feed && s.d.length && s.d[s.d.length - 1] > globalE) globalE = s.d[s.d.length - 1]; }
  const today = new Date().toISOString().slice(0, 10);
  for (const [isin, name] of names) {
    const s = series(isin);
    if (!s.feed) { if (S.prices) w.push(`${name}: ingen automatisk kurs. Indtast kurs under ⚙︎ for at holde den opdateret.`); continue; }
    const last = s.c[s.c.length - 1], lastD = s.d[s.d.length - 1];
    if (globalE && lastD < addDays(globalE, -5)) w.push(`${name}: seneste kurs er fra ${fmtDate(lastD)}.`);
    const recent = S.holdings.purchases.filter((h) => h.isin === isin).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    if (recent && recent.date > addDays(today, -60)) {
      const r = last / recent.price;
      if (r < 0.7 || r > 1.4) w.push(`${name} (${s.symbol}): kursen ligger langt fra din seneste købskurs. Tjek, at det er det rigtige papir.`);
    }
  }
  return w;
}

/* ---------- graf ---------- */
function chartHTML(pts) {
  if (pts.length < 2) return `<p class="muted small">Ikke nok kursdata endnu.</p>`;
  const step = Math.ceil(pts.length / 300);
  const P = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  chartHTML.last = P;
  const W = 360, H = 150, top = 8, bot = 20;
  const ys = P.map((p) => p.y);
  let min = Math.min(0, ...ys), max = Math.max(0, ...ys);
  if (max === min) max = min + 1;
  const X = (i) => (i / (P.length - 1)) * W;
  const Y = (v) => top + ((max - v) / (max - min)) * (H - top - bot);
  const line = P.map((p, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
  const y0 = Y(0).toFixed(1);
  const color = ys[ys.length - 1] >= 0 ? "var(--pos)" : "var(--neg)";
  return `<svg class="chart" id="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Udvikling">
    <line x1="0" x2="${W}" y1="${y0}" y2="${y0}" stroke="var(--line)" stroke-dasharray="3 3"/>
    <path d="${line}L${W},${y0}L0,${y0}Z" fill="${color}" opacity=".12"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <line id="cur" y1="${top}" y2="${H - bot}" stroke="var(--muted)" stroke-width="1" visibility="hidden"/>
    <circle id="dot" r="4" fill="${color}" visibility="hidden"/>
    <text x="0" y="${H - 5}" font-size="10" fill="var(--muted)">${esc(fmtDate(P[0].d))}</text>
    <text x="${W}" y="${H - 5}" font-size="10" fill="var(--muted)" text-anchor="end">${esc(fmtDate(P[P.length - 1].d))}</text>
  </svg>
  <div class="readout" id="readout"></div>`;
}
function attachChart() {
  const svg = document.getElementById("chart");
  if (!svg) return;
  const P = chartHTML.last;
  const ro = document.getElementById("readout"), cur = document.getElementById("cur"), dot = document.getElementById("dot");
  const ys = P.map((p) => p.y);
  let min = Math.min(0, ...ys), max = Math.max(0, ...ys); if (max === min) max = min + 1;
  const W = 360, H = 150, top = 8, bot = 20;
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const i = Math.round(f * (P.length - 1));
    const x = (i / (P.length - 1)) * W, y = top + ((max - P[i].y) / (max - min)) * (H - top - bot);
    cur.setAttribute("x1", x); cur.setAttribute("x2", x); cur.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x); dot.setAttribute("cy", y); dot.setAttribute("visibility", "visible");
    ro.textContent = `${fmtDate(P[i].d)} · ${sgnKr(P[i].y)}`;
  };
  const leave = () => { cur.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); ro.textContent = ""; };
  svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerleave", leave);
  svg.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") setTimeout(leave, 1500); });
}

/* ---------- visninger ---------- */
const groupBy = (H, f) => { const m = new Map(); for (const h of H) { const k = f(h); if (!m.has(k)) m.set(k, []); m.get(k).push(h); } return m; };
const priceInfo = () => {
  if (!S.prices || !S.prices.updated) return S.fetchError ? "" : "Henter kurser…";
  const t = new Date(S.prices.updated);
  return "Kurser fra " + t.toLocaleString("da-DK", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Copenhagen" });
};

function topbar(title, back) {
  return `<div class="top">${back ? `<a class="iconbtn" href="${back}">‹ Tilbage</a>` : `<h1>${esc(title)}</h1>`}
    <span><button class="iconbtn" data-act="refresh" aria-label="Opdater kurser">↻</button><a class="iconbtn" href="#settings" aria-label="Indstillinger">⚙︎</a></span></div>`;
}
function warnHTML() { const w = warnings(); return w.length ? `<div class="warn">${w.map((x) => `<div>${esc(x)}</div>`).join("")}</div>` : ""; }
function tabsHTML() { return `<div class="tabs" role="group" aria-label="Periode">${PERIODS.map(([k, l]) => `<button data-period="${k}" aria-pressed="${k === S.period}">${l}</button>`).join("")}</div>`; }

function summaryCard(label, H) {
  const r = compute(H, S.period), all = compute(H, "max");
  return `<div class="card"><div class="muted small">${esc(label)}</div>
    <div class="big">${kr(r.value)}</div>
    <div class="sub">${perf(r.pnl, r.pct)} <span class="muted small">${esc(PERIODS.find((p) => p[0] === S.period)[1])}</span></div>
    ${tabsHTML()}${chartHTML(r.pts)}
    ${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ""}
    <div class="muted small" style="margin-top:8px">Siden køb: ${perf(all.pnl, all.pct)}</div></div>`;
}
function rowHTML(href, name, sub, H, badge) {
  const r = compute(H, S.period);
  return `<a class="row" href="${href}"><div class="l"><div class="n">${esc(name)}${badge ? `<span class="badge">${esc(badge)}</span>` : ""}</div><div class="muted small">${esc(sub)}</div></div>
    <div class="r"><div>${kr(r.value)}</div><div class="small">${perf(r.pnl, r.pct)}</div></div></a>`;
}
function aktieRows(H, depotId) {
  const g = groupBy(H, (h) => h.isin);
  const items = [...g.entries()].map(([isin, L]) => ({ isin, L, v: compute(L, S.period).value })).sort((a, b) => b.v - a.v);
  return `<div class="list">${items.map(({ isin, L }) => {
    const s = series(isin);
    const href = depotId ? `#d-${depotId}-a-${isin}` : `#a-${isin}`;
    const qty = L.reduce((a, h) => a + h.qty, 0);
    return rowHTML(href, L[0].name, `${fmtNum(qty, qty % 1 ? 2 : 0)} stk.`, L, s.feed ? "" : "manuel kurs");
  }).join("")}</div>`;
}

function viewHome() {
  const H = S.holdings.purchases;
  const depots = S.holdings.depots.filter((d) => H.some((h) => h.depot === d.id));
  return topbar("Min beholdning") + `<div class="muted small">${esc(priceInfo())}</div>` + warnHTML() +
    summaryCard("Samlet beholdning", H) +
    `<h2>Depoter</h2><div class="list">${depots.map((d) => { const L = H.filter((h) => h.depot === d.id); return rowHTML("#d-" + d.id, d.name, (() => { const n = new Set(L.map((h) => h.isin)).size; return n === 1 ? "1 papir" : n + " papirer"; })(), L); }).join("")}</div>` +
    `<h2>Aktier og fonde</h2>` + aktieRows(H, null);
}
function viewDepot(id) {
  const depot = S.holdings.depots.find((d) => d.id === id);
  const H = S.holdings.purchases.filter((h) => h.depot === id);
  if (!depot || !H.length) return notFound();
  return topbar("", "#") + `<div class="title">${esc(depot.name)}</div><div class="muted small">${esc(priceInfo())}</div>` +
    summaryCard("Værdi i depotet", H) + `<h2>Aktier og fonde</h2>` + aktieRows(H, id);
}
function viewAktie(isin, depotId) {
  let H = S.holdings.purchases.filter((h) => h.isin === isin);
  if (depotId) H = H.filter((h) => h.depot === depotId);
  if (!H.length) return notFound();
  const s = series(isin);
  const depotName = (id) => (S.holdings.depots.find((d) => d.id === id) || { name: id }).name;
  const r = compute(H, "max");
  const cost = H.reduce((a, h) => a + h.costDKK, 0), qty = H.reduce((a, h) => a + h.qty, 0);
  const avg = H.reduce((a, h) => a + h.price * h.qty, 0) / qty;
  const last = s.c[s.c.length - 1], lastD = s.d[s.d.length - 1];
  const back = depotId ? "#d-" + depotId : "#";
  const info = [`ISIN ${isin}`, s.feed ? `kilde ${s.symbol}` : "manuel kurs"].join(" · ");
  return topbar("", back) + `<div class="title">${esc(H[0].name)}</div><div class="muted small">${esc(info)}</div>` +
    summaryCard(depotId ? "Værdi i " + depotName(depotId) : "Værdi i alt", H) +
    `<h2>Nøgletal</h2><div class="card"><div class="kv">
      <div class="k">Seneste kurs</div><div class="v">${fmtNum(last)} ${esc(s.cur)} <span class="muted small">(${esc(fmtDate(lastD))})</span></div>
      <div class="k">Antal</div><div class="v">${fmtNum(qty, qty % 1 ? 2 : 0)} stk.</div>
      <div class="k">Gns. købskurs</div><div class="v">${fmtNum(avg)} ${esc(H[0].currency)}</div>
      <div class="k">Købsværdi</div><div class="v">${kr(cost)}</div>
      <div class="k">Værdi nu</div><div class="v">${kr(r.value)}</div>
      <div class="k">Afkast siden køb</div><div class="v">${perf(r.pnl, r.pct)}</div></div></div>` +
    `<h2>Køb</h2><div class="list">${H.slice().sort((a, b) => (a.date < b.date ? -1 : 1)).map((h) => {
      const v = val(h, r.E || lastD), p = v - h.costDKK;
      return `<div class="row"><div class="l"><div class="n">${esc(h.label || "Køb")} · ${esc(fmtDate(h.date))}</div>
        <div class="muted small">${depotId ? "" : esc(depotName(h.depot)) + " · "}${fmtNum(h.qty, h.qty % 1 ? 2 : 0)} stk. à ${fmtNum(h.price)} ${esc(h.currency)}</div></div>
        <div class="r"><div>${kr(v)}</div><div class="small">${perf(p, (p / h.costDKK) * 100)}</div></div></div>`;
    }).join("")}</div>`;
}
function notFound() { return topbar("", "#") + `<p class="pad muted">Siden findes ikke.</p>`; }

function viewImport(msg) {
  return topbar("Importér beholdning", S.holdings ? "#settings" : null).replace(/<span>.*<\/span>/s, "") +
    `<div class="card"><p>Indsæt din beholdning som JSON. Den gemmes kun i denne browser på din telefon.</p>
    <textarea id="importText" placeholder='{"depots":[...],"purchases":[...]}' spellcheck="false" autocapitalize="off"></textarea>
    ${msg ? `<div class="warn">${esc(msg)}</div>` : ""}
    <div class="btns"><button class="btn" data-act="import">Importér</button></div></div>`;
}

function viewSettings() {
  const names = new Map(S.holdings.purchases.map((h) => [h.isin, h]));
  const feedRows = [...names.entries()].map(([isin, h]) => { const s = series(isin); return `<div class="row"><div class="l"><div class="n">${esc(h.name)}</div><div class="muted small">${esc(isin)}</div></div><div class="r small">${s.feed ? esc(s.symbol) : "ingen kilde"}</div></div>`; }).join("");
  const manual = [...names.entries()].filter(([isin]) => !series(isin).feed).map(([isin, h]) => {
    const s = series(isin);
    return `<form class="card" data-manual="${esc(isin)}"><div class="n">${esc(h.name)}</div>
      <div class="muted small">Seneste kurs: ${fmtNum(s.c[s.c.length - 1])} ${esc(s.cur)} (${esc(fmtDate(s.d[s.d.length - 1]))})</div>
      <input type="number" step="any" inputmode="decimal" name="p" placeholder="Ny kurs i ${esc(s.cur)}" required>
      <input type="date" name="d" value="${new Date().toISOString().slice(0, 10)}" required>
      <div class="btns"><button class="btn" type="submit">Gem kurs</button></div></form>`;
  }).join("");
  return topbar("", "#").replace(/<span>.*<\/span>/s, "") + `<div class="title">Indstillinger</div>` + warnHTML() +
    `<div class="muted small">${esc(priceInfo())}</div>` +
    `<h2>Kurskilder</h2><div class="list">${feedRows}</div>` +
    (manual ? `<h2>Manuelle kurser</h2>${manual}` : "") +
    `<h2>Sikkerhedskopi</h2><div class="card"><p class="small muted">Din beholdning ligger kun på denne telefon. Kopiér den som backup.</p>
    <textarea id="exportText" readonly spellcheck="false">${esc(JSON.stringify({ depots: S.holdings.depots, purchases: S.holdings.purchases.map(({ id, fxExact, ...p }) => p) }, null, 1))}</textarea>
    <div class="btns"><button class="btn ghost" data-act="copy">Kopiér</button><a class="btn ghost" href="#import">Importér ny</a><button class="btn ghost" data-act="wipe">Slet alt</button></div></div>`;
}

/* ---------- router ---------- */
function render() {
  const app = document.getElementById("app");
  const h = location.hash.slice(1);
  if (!S.holdings && h !== "import") { app.innerHTML = viewImport(); return; }
  let html, m;
  if (h === "import") html = viewImport();
  else if (!S.holdings) html = viewImport();
  else if (h === "settings") html = viewSettings();
  else if ((m = h.match(/^d-([a-z0-9_]+)-a-([A-Z0-9]{12})$/))) html = viewAktie(m[2], m[1]);
  else if ((m = h.match(/^d-([a-z0-9_]+)$/))) html = viewDepot(m[1]);
  else if ((m = h.match(/^a-([A-Z0-9]{12})$/))) html = viewAktie(m[1], null);
  else html = viewHome();
  app.innerHTML = html;
  attachChart();
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-period],[data-act]");
  if (!t) return;
  if (t.dataset.period) { S.period = t.dataset.period; save(LS.period, S.period); const y = window.scrollY; render(); window.scrollTo(0, y); return; }
  const act = t.dataset.act;
  if (act === "refresh") refreshPrices(true);
  if (act === "import") {
    try {
      const j = validateImport(document.getElementById("importText").value);
      save(LS.holdings, j); loadHoldings(); invalidate(); location.hash = ""; render();
    } catch (err) { document.getElementById("app").innerHTML = viewImport(err.message); document.getElementById("importText").value = ""; }
  }
  if (act === "copy") {
    const ta = document.getElementById("exportText"); ta.select();
    try { navigator.clipboard.writeText(ta.value); } catch { document.execCommand && document.execCommand("copy"); }
  }
  if (act === "wipe" && confirm("Slet beholdning og manuelle kurser fra denne telefon?")) {
    try { localStorage.removeItem(LS.holdings); localStorage.removeItem(LS.manual); } catch { /* ignore */ }
    S.holdings = null; S.manual = {}; invalidate(); location.hash = ""; render();
  }
});
document.addEventListener("submit", (e) => {
  const f = e.target.closest("form[data-manual]");
  if (!f) return;
  e.preventDefault();
  const isin = f.dataset.manual, p = parseFloat(String(f.p.value).replace(",", ".")), d = f.d.value;
  if (!(p > 0) || !d) return;
  const list = (S.manual[isin] || []).filter((x) => x.d !== d); list.push({ d, p });
  S.manual[isin] = list.sort((a, b) => (a.d < b.d ? -1 : 1));
  save(LS.manual, S.manual); invalidate(); render();
});
window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });

/* ---------- hent kurser ---------- */
async function refreshPrices(force) {
  if (!force && Date.now() - S.fetchedAt < 60000) return;
  try {
    const r = await fetch("data/prices.json?_=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    S.prices = await r.json(); S.fetchError = null; S.fetchedAt = Date.now();
  } catch (err) { S.fetchError = String(err.message || err); }
  invalidate();
  const ae = document.activeElement;
  if (!(ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName))) render();
}

loadHoldings();
render();
refreshPrices(true);
setInterval(() => { if (document.visibilityState === "visible") refreshPrices(false); }, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshPrices(false); });
