(() => {
  const $ = (id) => document.getElementById(id);
  const api = (path, body) =>
    fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" } : { credentials: "same-origin" })
      .then(async (r) => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));
  const msg = (el, text, kind = "") => { el.textContent = text; el.className = "msg" + (kind ? " " + kind : ""); };
  const when = (t) => (t ? "Last saved " + new Date(t).toLocaleString() : "Not set yet");
  const preview = () => {
    const t = $("token").value.trim(), s = ($("symbol").value.trim().replace(/^\$/, "") || "SIETCH").toUpperCase();
    $("prev").textContent = t || `$${s} · launching soon on Pons`;
  };

  function showEditor(site) {
    $("login").hidden = true; $("editor").hidden = false;
    $("token").value = site?.token || ""; $("symbol").value = site?.symbol || "SIETCH";
    $("updated").textContent = when(site?.updatedAt);
    preview(); $("token").focus();
  }
  function showLogin() { $("editor").hidden = true; $("login").hidden = false; $("password").value = ""; $("password").focus(); }

  $("login").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginBtn").disabled = true; msg($("loginMsg"), "Checking…");
    const r = await api("/api/admin/login", { password: $("password").value });
    $("loginBtn").disabled = false;
    if (!r.ok) { msg($("loginMsg"), r.data.error || "Sign-in failed", "err"); $("password").select(); return; }
    msg($("loginMsg"), "");
    const me = await api("/api/admin/me");
    showEditor(me.data.site);
  });

  $("token").addEventListener("input", preview);
  $("symbol").addEventListener("input", preview);
  $("editor").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("saveBtn").disabled = true; msg($("saveMsg"), "Saving…");
    const r = await api("/api/admin/site", { token: $("token").value, symbol: $("symbol").value });
    $("saveBtn").disabled = false;
    if (r.ok) { msg($("saveMsg"), r.data.token ? "Saved. The CA is live on sietch.works." : "Saved. The CA bar shows “launching soon” again.", "ok"); $("updated").textContent = when(r.data.updatedAt); }
    else if (r.data.error === "Sign in first") showLogin();
    else msg($("saveMsg"), r.data.error || "Could not save", "err");
  });
  $("logout").addEventListener("click", async () => { await api("/api/admin/logout", {}); showLogin(); });

  api("/api/admin/me").then((r) => (r.data.signedIn ? showEditor(r.data.site) : showLogin()));
})();
