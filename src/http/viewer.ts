import { markSvg } from "./mark.js";
/**
 * The person's console: live screen, take/release control, help requests, snapshots,
 * audit trail, and how to connect an agent (MCP URL, API tokens). One self-contained page.
 * A signed-in browser uses its session; a pasted API token stays in sessionStorage and is
 * exchanged for an HttpOnly view cookie.
 */
export const MARK_SVG = markSvg("mk0");

/** Shared look for the console and the sign-in pages. */
export const BRAND_CSS = `
  :root { --bg:#0b0a09; --panel:#13110f; --panel2:#181512; --line:rgba(255,236,214,.09); --line2:rgba(255,236,214,.16);
    --ink:#f1ebe3; --mute:#9a9188; --dim:#6f675f; --gold:#e7a15e; --gold2:#f3c48c; --ok:#7fcf9a; --warn:#e7a15e; --bad:#ef7a6a;
    --serif:"Newsreader",ui-serif,Georgia,serif; --sans:"Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
    --mono:"IBM Plex Mono",ui-monospace,"Cascadia Mono",Menlo,monospace }
  * { box-sizing:border-box }
  [hidden] { display:none !important }
  html,body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 var(--sans); -webkit-font-smoothing:antialiased }
  a { color:inherit }
  .mono { font-family:var(--mono); font-size:12px }
  .brand { display:inline-flex; align-items:center; gap:10px; font-weight:500; font-size:16px; letter-spacing:-.01em; text-decoration:none }
  .brand svg { width:24px; height:24px }
  button, .btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; height:34px; padding:0 14px; border-radius:999px;
    background:rgba(255,255,255,.04); color:var(--ink); border:1px solid var(--line2); font:500 13px var(--sans); cursor:pointer; text-decoration:none; white-space:nowrap }
  button:hover, .btn:hover { background:rgba(255,255,255,.08) }
  button.primary, .btn.primary { background:#e7a15e; color:#1b120a; border-color:transparent }
  button.primary:hover, .btn.primary:hover { filter:brightness(1.06) }
  button:disabled { opacity:.45; cursor:default }
  input { height:42px; background:#0e0c0b; color:var(--ink); border:1px solid var(--line2); border-radius:12px; padding:0 14px; font:15px var(--sans); width:100%; outline:none }
  input:focus { border-color:rgba(231,161,94,.6); box-shadow:0 0 0 3px rgba(231,161,94,.12) }
  .err { color:var(--bad); min-height:1.4em; margin:8px 0 0 }
`;

export const FONTS_LINK = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Newsreader:opsz,wght@6..72,400;6..72,500&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet">`;

export function viewerHtml(publicUrl: string): string {
  const mcp = `${publicUrl}/mcp`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sietch · Console</title>
${FONTS_LINK}
<style>
${BRAND_CSS}
  /* sign-in card */
  .login { min-height:100vh; display:grid; place-items:center; padding:24px;
    background:radial-gradient(ellipse 60% 50% at 50% 0%, rgba(231,161,94,.10), transparent 70%) }
  .card { width:100%; max-width:420px; background:var(--panel); border:1px solid var(--line); border-radius:22px; padding:30px 28px; box-shadow:0 30px 80px rgba(0,0,0,.5) }
  .card h1 { font:400 34px/1.1 var(--serif); margin:22px 0 8px; letter-spacing:-.01em }
  .card p { color:var(--mute); margin:0 0 18px }
  .card .or { display:flex; align-items:center; gap:10px; color:var(--dim); font-size:12px; margin:22px 0 14px }
  .card .or::before, .card .or::after { content:""; flex:1; height:1px; background:var(--line) }
  .card .full { width:100%; height:42px; font-size:14px }

  /* app */
  .top { height:58px; display:flex; align-items:center; gap:14px; padding:0 18px; border-bottom:1px solid var(--line); background:rgba(11,10,9,.9) }
  .crumb { color:var(--dim) } .crumb b { color:var(--ink); font-weight:500 }
  .pill { display:inline-flex; align-items:center; gap:6px; height:24px; padding:0 10px; border-radius:999px; border:1px solid var(--line2); color:var(--mute); font:500 11.5px var(--mono); text-transform:uppercase; letter-spacing:.06em }
  .pill::before { content:""; width:6px; height:6px; border-radius:50%; background:currentColor }
  .pill.running { color:var(--ok); border-color:rgba(127,207,154,.3) } .pill.paused, .pill.starting { color:var(--warn); border-color:rgba(231,161,94,.3) } .pill.error { color:var(--bad) }
  .pill.held { color:var(--gold2); border-color:rgba(231,161,94,.45); background:rgba(231,161,94,.1) }
  .spacer { flex:1 }
  .who { color:var(--mute); font-size:13px }
  main { display:grid; grid-template-columns:minmax(0,1fr) 380px; height:calc(100vh - 58px) }
  .stagewrap { padding:18px; min-width:0; display:flex; flex-direction:column; gap:10px }
  .window { position:relative; flex:1; min-height:0; border:1px solid var(--line2); border-radius:16px; background:#070605; overflow:hidden; display:flex; flex-direction:column; box-shadow:0 24px 60px rgba(0,0,0,.45) }
  .wbar { height:38px; flex:none; display:flex; align-items:center; gap:8px; padding:0 14px; border-bottom:1px solid var(--line); color:var(--mute); font-size:12.5px }
  .wbar i { width:10px; height:10px; border-radius:50%; background:#2a2521; display:inline-block }
  .screen { position:relative; flex:1; min-height:0; display:flex; align-items:center; justify-content:center; background:#050404 }
  .screen img, .screen iframe { max-width:100%; max-height:100%; border:0; display:block }
  .screen iframe { width:100%; height:100% }
  .empty { text-align:center; color:var(--mute) }
  .empty h2 { font:400 30px/1.15 var(--serif); color:var(--ink); margin:0 0 8px }
  .empty p { margin:0 0 18px }
  .screen.input img { cursor:crosshair; outline:2px solid var(--gold); outline-offset:-2px }
  .typebar { display:none; gap:8px }
  .stagewrap.input .typebar { display:flex }
  .hint { color:var(--dim); font-size:12.5px }
  aside { overflow:auto; border-left:1px solid var(--line); background:var(--panel) }
  section { padding:18px; border-bottom:1px solid var(--line) }
  h3 { margin:0 0 12px; font:500 11px var(--mono); letter-spacing:.14em; text-transform:uppercase; color:var(--mute) }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center }
  .field { display:flex; align-items:center; gap:8px; background:#0e0c0b; border:1px solid var(--line); border-radius:10px; padding:6px 6px 6px 12px; margin-bottom:8px }
  .field code { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:12px var(--mono); color:var(--gold2) }
  .field button { height:28px; padding:0 10px; font-size:12px }
  .small { color:var(--mute); font-size:12.5px; margin:6px 0 10px }
  .tok { display:flex; align-items:center; gap:8px; padding:8px 0; border-top:1px solid var(--line); font-size:13px }
  .tok span { flex:1; min-width:0 } .tok small { color:var(--dim); display:block; font-size:11.5px }
  .tok button { height:26px; padding:0 10px; font-size:12px }
  .newtok { border:1px solid rgba(231,161,94,.35); background:rgba(231,161,94,.06); border-radius:12px; padding:10px 12px; margin:8px 0 }
  .help { border:1px solid rgba(231,161,94,.4); background:rgba(231,161,94,.06); border-radius:12px; padding:12px; margin-top:8px }
  .help b { color:var(--gold2) } .help p { margin:4px 0 10px; color:var(--ink) }
  ol.audit { list-style:none; margin:0; padding:0 }
  ol.audit li { display:grid; grid-template-columns:62px 50px 1fr; gap:8px; padding:6px 0; border-bottom:1px solid rgba(255,236,214,.05); color:var(--ink) }
  ol.audit li > span:first-child { color:var(--dim) }
  .agent { color:#b9c7ff } .human { color:var(--gold2) } .system { color:var(--dim) } .fail { color:var(--bad) }
  @media (max-width: 900px) { main { grid-template-columns:1fr; height:auto } .window { min-height:60vh } aside { border-left:0 } }
</style>
</head>
<body>
<div id="login" class="login">
  <div class="card">
    <a class="brand" href="/">${markSvg("mk1")}Sietch</a>
    <h1>Open your desktop</h1>
    <p>Sign in with a code sent to your email. A new address gets a new account.</p>
    <a class="btn primary full" href="/auth/login?next=/console">Continue with email</a>
    <div class="or">or use an API token</div>
    <input id="token" type="password" placeholder="kd_…" autocomplete="off" aria-label="API token">
    <div class="row" style="margin-top:10px"><button id="go" class="full">Open with token</button></div>
    <p class="err" id="loginErr"></p>
  </div>
</div>

<div id="app" hidden>
  <header class="top">
    <a class="brand" href="/">${markSvg("mk2")}Sietch</a>
    <span class="crumb">/ <b>Console</b></span>
    <span id="state" class="pill">…</span>
    <span id="hold" class="pill held" hidden>you have control</span>
    <span class="mono" id="quota" style="color:var(--dim)"></span>
    <span class="spacer"></span>
    <button id="startBtn">Start</button>
    <button id="pauseBtn">Pause</button>
    <button id="holdBtn" class="primary">Take control</button>
    <span class="who" id="who"></span>
    <form method="post" action="/auth/logout" id="logout" hidden style="margin:0"><button id="logoutBtn">Sign out</button></form>
    <button id="forget" hidden>Forget token</button>
  </header>
  <main>
    <div class="stagewrap" id="stagewrap">
      <div class="window">
        <div class="wbar"><i></i><i></i><i></i><span style="margin-left:6px">Desktop · live view</span><span class="spacer"></span><span id="res" class="mono"></span></div>
        <div class="screen" id="screen">
          <div class="empty" id="empty">
            <h2>Your desktop is asleep</h2>
            <p>It wakes on its own when your agent calls a tool. Or start it now.</p>
            <button class="primary" id="startBig">Start desktop</button>
          </div>
          <img id="frame" alt="Desktop screen" hidden>
          <iframe id="vnc" title="Desktop" hidden></iframe>
        </div>
      </div>
      <div class="typebar"><input id="typeIn" placeholder="Type on the desktop, Enter sends (only the length is logged)"><button id="keyEnter">Enter</button><button id="keyEsc">Esc</button></div>
      <div class="hint" id="hint">Take control to click and type on the desktop yourself. Your agent waits until you give it back.</div>
    </div>
    <aside>
      <section id="planBox">
        <h3>Plan <span class="pill" id="planTier" style="margin-left:6px">free</span></h3>
        <p class="small" id="planLine">Pro and Team unlock more snapshots, a longer audit trail and more calls.</p>
        <div id="planLimits" class="small mono" style="margin:8px 0 10px"></div>
        <div class="row" id="planActions"><button class="primary" id="walletBtn">Connect wallet</button><button id="walletOff" hidden>Disconnect</button></div>
        <div class="row" id="payRow" hidden style="margin-top:10px"><button class="primary" id="payPro">Pay $50 · Pro</button><button id="payTeam">Pay $100 · Team</button></div>
        <div class="row" id="claimRow" hidden style="margin-top:10px"><input id="claimIn" placeholder="Paid already? Paste the transaction hash" style="flex:1;height:34px;font-size:12px;border-radius:999px"><button id="claimBtn">Check</button></div>
        <div class="row" id="idleRow" hidden style="margin-top:10px"><span class="small" style="flex:1">Pause when idle after</span><input id="idleIn" type="number" style="width:84px;height:34px;font-size:13px;border-radius:999px;text-align:center"><span class="small">min</span><button id="idleSave">Save</button></div>
        <div class="small" id="planMsg" style="margin-top:8px;color:var(--gold2)"></div>
        <div class="small" id="planErr" style="color:#ff9d8a;margin-top:8px"></div>
      </section>
      <section>
        <h3>Connect your agent</h3>
        <div class="field"><code id="mcpUrl">${mcp}</code><button data-copy="${mcp}">Copy</button></div>
        <p class="small">Add it as a remote MCP server. Clients with sign-in (Claude, ChatGPT, Cursor) open a browser to approve.</p>
        <div class="field"><code>claude mcp add --transport http sietch ${mcp}</code><button data-copy="claude mcp add --transport http sietch ${mcp}">Copy</button></div>
        <p class="small" style="margin-top:14px">No OAuth in your client? Use an API token as <span class="mono">Authorization: Bearer …</span></p>
        <div class="row"><input id="tokLabel" placeholder="Token name, e.g. cursor" style="flex:1;height:34px;font-size:13px;border-radius:999px"><button id="tokNew">Create token</button></div>
        <div id="tokOut"></div>
        <div id="toks" style="margin-top:8px"></div>
      </section>
      <section><h3>Help requests</h3><div id="help"><span class="small">None open.</span></div></section>
      <section><h3>Snapshots</h3><div id="snaps"></div><div class="row" style="margin-top:10px"><button id="snapBtn">Take snapshot</button></div></section>
      <section><h3>Audit trail</h3><ol class="audit mono" id="audit"></ol></section>
    </aside>
  </main>
</div>
<script>
const $ = (id) => document.getElementById(id);
let token = sessionStorage.getItem("kd_token") || "";
let status = null, frameTimer = null, es = null;
const api = async (path, opts = {}) => {
  const auth = token ? { "Authorization": "Bearer " + token } : {};
  const r = await fetch("/api" + path, { ...opts, headers: { ...auth, "Content-Type": "application/json", ...(opts.headers || {}) } });
  const body = r.headers.get("content-type")?.includes("json") ? await r.json() : null;
  if (!r.ok) throw new Error(body?.error || r.statusText);
  return body;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
const time = (t) => new Date(t).toLocaleTimeString([], { hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false });
const ago = (t) => { if (!t) return "never used"; const s = (Date.now() - t) / 1000; return s < 90 ? "used just now" : s < 5400 ? "used " + Math.round(s / 60) + " min ago" : s < 129600 ? "used " + Math.round(s / 3600) + " h ago" : "used " + Math.round(s / 86400) + " d ago"; };

async function open() {
  $("loginErr").textContent = "";
  try {
    if (token) { await api("/view-session", { method: "POST" }); sessionStorage.setItem("kd_token", token); }
    const me = await api("/me");
    $("who").textContent = me.email || me.name;
    $("logout").hidden = !me.signedIn;
    $("forget").hidden = me.signedIn;
    $("login").hidden = true; $("app").hidden = false;
    await refresh(); await Promise.all([loadAudit(), loadHelp(), loadSnaps(), loadTokens(), loadPlan()]);
    es = new EventSource("/api/events");
    let qt = null;
    es.addEventListener("audit", (m) => {
      const row = JSON.parse(m.data).row;
      addAudit(row, true);
      // agent calls change the quota and can wake the desktop: refresh, at most once a second
      if (row.actor === "agent" && !qt) qt = setTimeout(() => { qt = null; refresh().catch(() => {}); }, 1000);
    });
    es.addEventListener("status", () => refresh());
    es.addEventListener("takeover", () => refresh());
    es.addEventListener("help", () => loadHelp());
  } catch (e) {
    if (token) { sessionStorage.removeItem("kd_token"); token = ""; }
    $("loginErr").textContent = e.message;
  }
}
$("go").onclick = () => { token = $("token").value.trim(); if (token) open(); };
$("token").onkeydown = (e) => { if (e.key === "Enter") $("go").click(); };
$("forget").onclick = () => { sessionStorage.removeItem("kd_token"); location.reload(); };
$("logoutBtn").onclick = () => sessionStorage.removeItem("kd_token");
// a signed-in browser wins over a token left in this tab from before
fetch("/api/me").then(async (r) => {
  const me = r.ok ? await r.json() : null;
  if (me && me.signedIn) { sessionStorage.removeItem("kd_token"); token = ""; open(); }
  else if (token) open();
});

async function refresh() {
  status = await api("/desktop");
  const st = $("state"); st.textContent = status.status; st.className = "pill " + status.status.replace(" ", "-");
  const held = !!status.takeover;
  $("hold").hidden = !held;
  $("holdBtn").textContent = held ? "Give control back" : "Take control";
  $("quota").textContent = status.quota.used + " / " + status.quota.limit + " calls today";
  const running = status.status === "running";
  $("startBtn").hidden = running; $("pauseBtn").hidden = !running;
  $("holdBtn").disabled = !running && !held;
  $("screen").classList.toggle("input", held && running);
  $("stagewrap").classList.toggle("input", held && running);
  $("hint").textContent = held ? "You have control. Click on the screen and type below. Give control back when you are done." : "Take control to click and type on the desktop yourself. Your agent waits until you give it back.";
  showScreen();
}

function showScreen() {
  const running = status && status.status === "running";
  $("empty").hidden = running;
  clearInterval(frameTimer); frameTimer = null;
  if (!running) { $("frame").hidden = true; $("vnc").hidden = true; $("res").textContent = ""; return; }
  // the docker runtime serves noVNC; the local runtime streams frames
  fetch("/vnc/vnc.html", { method: "HEAD" }).then((r) => {
    if (r.ok) {
      $("frame").hidden = true; $("vnc").hidden = false;
      if (!$("vnc").src) $("vnc").src = "/vnc/vnc.html?autoconnect=1&resize=scale&reconnect=1&path=vnc/websockify";
    } else {
      $("vnc").hidden = true;
      const tick = async () => {
        const r = await fetch("/api/desktop/screen.png", { cache: "no-store", headers: token ? { "Authorization": "Bearer " + token } : {} });
        if (!r.ok) return;
        const url = URL.createObjectURL(await r.blob());
        const img = $("frame"), old = img.src;
        img.onload = () => { img.hidden = false; $("res").textContent = img.naturalWidth + " × " + img.naturalHeight; if (old.startsWith("blob:")) URL.revokeObjectURL(old); };
        img.src = url;
      };
      tick(); frameTimer = setInterval(tick, 1000);
    }
  });
}

$("frame").onclick = async (e) => {
  if (!status?.takeover) return;
  const img = e.currentTarget, r = img.getBoundingClientRect();
  const x = Math.round((e.clientX - r.left) * img.naturalWidth / r.width), y = Math.round((e.clientY - r.top) * img.naturalHeight / r.height);
  await api("/desktop/input", { method: "POST", body: JSON.stringify({ kind: "click", x, y }) }).catch(alertLine);
};
$("typeIn").onkeydown = async (e) => {
  if (e.key !== "Enter") return;
  const text = e.target.value; e.target.value = "";
  if (text) await api("/desktop/input", { method: "POST", body: JSON.stringify({ kind: "type", text }) }).catch(alertLine);
  await api("/desktop/input", { method: "POST", body: JSON.stringify({ kind: "key", key: "Enter" }) }).catch(alertLine);
};
$("keyEnter").onclick = () => api("/desktop/input", { method: "POST", body: JSON.stringify({ kind: "key", key: "Enter" }) }).catch(alertLine);
$("keyEsc").onclick = () => api("/desktop/input", { method: "POST", body: JSON.stringify({ kind: "key", key: "Escape" }) }).catch(alertLine);
function alertLine(e) { addAudit({ ts: Date.now(), actor: "system", action: "console", ok: false, detail: e.message }, true); }

$("holdBtn").onclick = async () => { await api("/takeover", { method: "POST", body: JSON.stringify({ hold: !status.takeover }) }).catch(alertLine); refresh(); };
const start = async (e) => {
  const b = e.currentTarget; b.disabled = true; const label = b.textContent; b.textContent = "Starting…";
  try { await api("/desktop/start", { method: "POST" }); } catch (err) { alertLine(err); }
  b.disabled = false; b.textContent = label; refresh();
};
$("startBtn").onclick = start; $("startBig").onclick = start;
$("pauseBtn").onclick = async () => { await api("/desktop/pause", { method: "POST" }).catch(alertLine); refresh(); };

for (const b of document.querySelectorAll("[data-copy]")) b.onclick = async () => {
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1400); } catch {}
};

// ---- plan: link a wallet by signature, pay from it, the chain is the receipt ----
let plan = null;
const short = (a) => a ? a.slice(0, 6) + "…" + a.slice(-4) : "";
const usd = (n) => "$" + Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const day = (iso) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
function showPlan(p) {
  plan = p;
  const c = p.pay || {};
  const paid = p.tier !== "free";
  $("planTier").textContent = p.tier;
  $("planTier").className = "pill " + (paid ? "running" : "");
  const l = p.limits || {};
  $("planLimits").textContent = l.snapshots ? l.snapshots + " snapshots · " + l.auditDays + "-day audit · " + l.dailyCalls.toLocaleString() + " calls/day" : "";
  const price = "Pro " + usd(c.proUsd || 50) + " · Team " + usd(c.teamUsd || 100) + " per " + (c.periodDays || 30) + " days, in " + (c.symbol || "USDC") + ".";
  if (paid) $("planLine").textContent = (p.tier === "team" ? "Team" : "Pro") + " until " + day(p.paidUntil) + ". Pay again to extend." + (p.wallet ? " Wallet " + short(p.wallet) + "." : "");
  else if (!c.ready) $("planLine").textContent = price + " Payments open at launch.";
  else if (p.wallet) $("planLine").textContent = price + " Pay from " + short(p.wallet) + ".";
  else $("planLine").textContent = price + " Connect the wallet you will pay from and sign once (no gas).";
  $("walletBtn").hidden = !!p.wallet;
  $("walletOff").hidden = !p.wallet;
  $("payRow").hidden = !(c.ready && p.wallet);
  $("claimRow").hidden = !(c.ready && p.wallet);
  $("payPro").textContent = "Pay " + usd(c.proUsd || 50) + " · Pro";
  $("payTeam").textContent = "Pay " + usd(c.teamUsd || 100) + " · Team";
  $("idleRow").hidden = !paid;
  if (paid) { $("idleIn").min = l.idleMinMinutes; $("idleIn").max = l.idleMaxMinutes; $("idleIn").value = p.idleMinutes || 20; }
}
async function loadPlan() { showPlan(await api("/plan")); }
const planFail = (e) => { $("planMsg").textContent = ""; $("planErr").textContent = (e && e.code === 4001) ? "You closed the wallet request." : (e.message || String(e)); };
const wallet = () => { if (!window.ethereum) throw new Error("No wallet found in this browser. Install MetaMask, Rabby or another wallet extension."); return window.ethereum; };
$("walletBtn").onclick = async () => {
  $("planErr").textContent = "";
  $("walletBtn").disabled = true;
  try {
    const eth = wallet();
    const [address] = await eth.request({ method: "eth_requestAccounts" });
    const c = await api("/plan/wallet/challenge", { method: "POST", body: JSON.stringify({ address }) });
    const hex = "0x" + Array.from(new TextEncoder().encode(c.message), (b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await eth.request({ method: "personal_sign", params: [hex, address] });
    showPlan(await api("/plan/wallet/verify", { method: "POST", body: JSON.stringify({ nonce: c.nonce, signature }) }));
  } catch (e) { planFail(e); }
  $("walletBtn").disabled = false;
};
$("walletOff").onclick = async () => { showPlan(await api("/plan/wallet", { method: "DELETE" })); };
// checks a payment, waiting for the chain to confirm it
async function claim(hash) {
  $("planErr").textContent = "";
  for (let i = 0; i < 40; i++) {
    $("planMsg").textContent = "Checking the payment on chain…";
    const r = await fetch("/api/plan/payment", { method: "POST", headers: { ...(token ? { "Authorization": "Bearer " + token } : {}), "Content-Type": "application/json" }, body: JSON.stringify({ txHash: hash }) });
    const body = await r.json().catch(() => ({}));
    if (r.status === 202) { $("planMsg").textContent = "Waiting for the transaction to confirm…"; await new Promise((res) => setTimeout(res, 3000)); continue; }
    if (!r.ok) throw new Error(body.error || r.statusText);
    showPlan(body);
    $("planMsg").textContent = "Paid. " + (body.tier === "team" ? "Team" : "Pro") + " is on until " + day(body.paidUntil) + ".";
    refresh().catch(() => {}); loadSnaps().catch(() => {});
    return;
  }
  throw new Error("The transaction is still not confirmed. Paste its hash below in a few minutes.");
}
async function pay(tier) {
  const c = plan.pay;
  $("planErr").textContent = "";
  try {
    const eth = wallet();
    const [from] = await eth.request({ method: "eth_requestAccounts" });
    if (from.toLowerCase() !== plan.wallet.toLowerCase()) throw new Error("Switch your wallet to " + short(plan.wallet) + ", the one linked here, or connect this one instead.");
    const chainHex = "0x" + Number(c.chainId).toString(16);
    try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] }); }
    catch (e) { if (e && e.code === 4902) await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: chainHex, chainName: c.chainName || "Chain " + c.chainId, rpcUrls: [c.rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, ...(c.explorer ? { blockExplorerUrls: [c.explorer] } : {}) }] }); else throw e; }
    const units = BigInt(Math.round((tier === "team" ? c.teamUsd : c.proUsd) * 100)) * 10n ** BigInt(c.decimals) / 100n;
    const data = "0xa9059cbb" + c.payTo.toLowerCase().replace(/^0x/, "").padStart(64, "0") + units.toString(16).padStart(64, "0");
    $("planMsg").textContent = "Confirm the payment in your wallet…";
    const hash = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: c.token, data }] });
    $("claimIn").value = hash;
    await claim(hash);
  } catch (e) { planFail(e); }
}
$("payPro").onclick = () => pay("pro");
$("payTeam").onclick = () => pay("team");
$("claimBtn").onclick = () => { const h = $("claimIn").value.trim(); if (h) claim(h).catch(planFail); };
$("idleSave").onclick = async () => {
  $("planErr").textContent = "";
  try { showPlan(await api("/plan/idle", { method: "PUT", body: JSON.stringify({ minutes: Number($("idleIn").value) }) })); refresh().catch(() => {}); }
  catch (e) { $("planErr").textContent = e.message; }
};

async function loadTokens() {
  const list = await api("/tokens");
  $("toks").innerHTML = "";
  for (const t of list) {
    const div = document.createElement("div"); div.className = "tok";
    div.innerHTML = '<span>' + esc(t.label) + '<small>' + new Date(t.createdAt).toLocaleDateString() + ' · ' + ago(t.lastUsedAt) + '</small></span><button>Revoke</button>';
    div.querySelector("button").onclick = () => api("/tokens/" + t.id, { method: "DELETE" }).then(loadTokens).catch(alertLine);
    $("toks").append(div);
  }
}
$("tokNew").onclick = async () => {
  try {
    const r = await api("/tokens", { method: "POST", body: JSON.stringify({ label: $("tokLabel").value }) });
    $("tokLabel").value = "";
    $("tokOut").innerHTML = '<div class="newtok"><div class="small" style="margin:0 0 6px;color:var(--gold2)">Copy it now. It is not shown again.</div><div class="field" style="margin:0"><code></code><button>Copy</button></div></div>';
    $("tokOut").querySelector("code").textContent = r.token;
    $("tokOut").querySelector("button").onclick = async (e) => { await navigator.clipboard.writeText(r.token).catch(() => {}); e.target.textContent = "Copied"; };
    loadTokens();
  } catch (e) { alertLine(e); }
};

function addAudit(row, prepend) {
  const li = document.createElement("li");
  li.innerHTML = '<span>' + time(row.ts) + '</span><span class="' + esc(row.actor) + '">' + esc(row.actor) + '</span><span class="' + (row.ok ? "" : "fail") + '">' + esc(row.action) + (row.detail ? " · " + esc(row.detail) : "") + '</span>';
  const list = $("audit");
  prepend ? list.prepend(li) : list.append(li);
  while (list.children.length > 300) list.lastChild.remove();
}
async function loadAudit() { $("audit").innerHTML = ""; (await api("/audit?limit=100")).forEach((r) => addAudit(r, false)); }

async function loadHelp() {
  const open = (await api("/help")).filter((h) => h.status === "pending");
  $("help").innerHTML = open.length ? "" : '<span class="small">None open.</span>';
  for (const h of open) {
    const div = document.createElement("div"); div.className = "help";
    div.innerHTML = '<b>' + esc(h.kind) + '</b><p>' + esc(h.message) + '</p><div class="row"><button class="primary">Done</button><button>Decline</button></div>';
    const [done, decline] = div.querySelectorAll("button");
    done.onclick = () => api("/help/" + h.id, { method: "POST", body: JSON.stringify({ outcome: "resolved" }) }).then(loadHelp);
    decline.onclick = () => api("/help/" + h.id, { method: "POST", body: JSON.stringify({ outcome: "declined" }) }).then(loadHelp);
    $("help").append(div);
  }
}

async function loadSnaps() {
  const snaps = await api("/snapshots");
  $("snaps").innerHTML = snaps.length ? "" : '<span class="small">No snapshots yet.</span>';
  for (const s of snaps) {
    const div = document.createElement("div"); div.className = "tok";
    div.innerHTML = '<span>' + esc(s.name) + '<small>' + new Date(s.createdAt).toLocaleString() + '</small></span><button>Restore</button><button>Delete</button>';
    const [restore, del] = div.querySelectorAll("button");
    restore.onclick = () => api("/snapshots/" + s.id + "/restore", { method: "POST" }).then(refresh).catch(alertLine);
    del.onclick = () => api("/snapshots/" + s.id, { method: "DELETE" }).then(loadSnaps).catch(alertLine);
    $("snaps").append(div);
  }
}
$("snapBtn").onclick = async (e) => { e.target.disabled = true; await api("/snapshots", { method: "POST", body: JSON.stringify({ name: "console " + new Date().toLocaleString() }) }).catch(alertLine); e.target.disabled = false; loadSnaps(); };
</script>
</body>
</html>`;
}
