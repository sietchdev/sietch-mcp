// Sietch landing: fits each 2576x1449 stage to the screen, stacks slides, and runs the small live demos.
(() => {
  const W = 2576, H = 1449;
  const root = document.documentElement;
  const slides = [...document.querySelectorAll(".slide")];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // phones and narrow screens get one scrolling page instead of stacked slides (see landing.css)
  const flowMq = matchMedia("(max-width: 900px), (orientation: portrait) and (max-width: 1100px)");
  const flow = () => flowMq.matches;

  // ---------- snap markers, one per slide ----------
  slides.forEach((_, i) => {
    const m = document.createElement("div");
    m.className = "snap-mark";
    m.style.top = `${i * 100}vh`;
    document.body.append(m);
  });

  // ---------- fit ----------
  const fit = () => {
    const s = Math.min(innerWidth / W, innerHeight / H);
    root.style.setProperty("--s", String(s));
  };
  fit();
  addEventListener("resize", fit);

  // letterbox fill uses the same art
  for (const el of [...slides, document.querySelector(".still-bg")]) {
    const art = el && el.querySelector(".art"), fill = el && el.querySelector(".fill");
    if (art && fill) fill.style.backgroundImage = `url("${art.getAttribute("src")}")`;
  }

  // compare with the reference art: add ?ref to the URL
  if (new URLSearchParams(location.search).has("ref")) {
    root.classList.add("show-ref");
    if (new URLSearchParams(location.search).get("ref") === "solo") root.classList.add("ref-solo");
    for (const el of slides) {
      const img = document.createElement("img");
      img.className = "ref";
      img.src = `/site-ref/${el.dataset.art}.jpg`;
      el.querySelector(".stage").append(img);
    }
  }

  // ---------- words ----------
  for (const t of document.querySelectorAll("[data-words]")) {
    let i = 0;
    for (const ln of t.querySelectorAll(".ln")) {
      ln.innerHTML = ln.textContent.trim().split(/\s+/).map((w) => `<span class="w" style="transition-delay:${0.12 + i++ * 0.07}s">${w}</span>`).join(" ");
    }
  }
  // stagger the rest of each slide
  for (const el of slides) {
    [...el.querySelectorAll("[data-a]")].forEach((n, i) => {
      if (!n.style.transitionDelay) n.style.transitionDelay = `${0.25 + i * 0.07}s`;
    });
  }

  // ---------- which slide is on ----------
  const dots = document.querySelector(".dots");
  slides.forEach((el, i) => {
    const b = document.createElement("button");
    b.setAttribute("aria-label", el.getAttribute("aria-label") || `Slide ${i + 1}`);
    b.addEventListener("click", () => go(i));
    dots.append(b);
  });
  let current = -1;
  const setOn = (i) => {
    if (i === current) return;
    current = i;
    slides.forEach((el, j) => {
      if (j === i) el.classList.add("on");
      dots.children[j].classList.toggle("on", j === i);
    });
    slides[i].dispatchEvent(new CustomEvent("enter"));
  };
  const go = (i) => {
    i = Math.max(0, Math.min(slides.length - 1, i));
    slides[i].classList.add("on"); // start its entrance while it slides in
    scrollTo({ top: i * innerHeight, behavior: reduce ? "auto" : "smooth" });
  };

  // ---------- stacking: the slide underneath shrinks and darkens as the next one covers it ----------
  const onScroll = () => {
    if (flow()) {
      for (const el of slides) {
        el.style.transform = ""; el.style.borderRadius = ""; el.style.pointerEvents = "";
        const st = el.querySelector(".stage"); if (st) st.style.opacity = "";
      }
      return;
    }
    const vh = innerHeight, y = scrollY;
    slides.forEach((el, i) => {
      const p = Math.min(1, Math.max(0, (y - i * vh) / vh));
      if (el.classList.contains("still")) {
        // content leaves while the next slide's content rises over the same, unmoving background
        const st = el.querySelector(".stage");
        if (st) { st.style.opacity = String(Math.max(0, 1 - p * 1.6)); }
        el.style.pointerEvents = p > 0.5 ? "none" : "";
        return;
      }
      if (reduce) { el.style.transform = ""; return; }
      el.style.transform = p > 0 ? `scale(${1 - p * 0.07}) translateY(${p * -2}%)` : "";
      el.style.borderRadius = p > 0 ? `${p * 28}px` : "";
      el.querySelector(".shade").style.opacity = String(p * 0.6);
    });
    setOn(Math.min(slides.length - 1, Math.round(y / vh)));
  };
  const still = document.querySelector(".still-bg");
  for (const el of slides) { const d = document.createElement("div"); d.className = "shade"; el.append(d); }
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll);
  onScroll();
  // phone layout: each part comes in when it scrolls into view
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((list) => {
      for (const en of list) if (en.isIntersecting && flow()) en.target.classList.add("on");
    }, { rootMargin: "0px 0px -12% 0px" });
    slides.forEach((el) => io.observe(el));
  }
  flowMq.addEventListener?.("change", onScroll);

  // one wheel gesture = one slide (trackpads and mice alike); touch keeps native snapping
  let lockUntil = 0, acc = 0, accT = 0, lastEv = 0, coasting = false;
  addEventListener("wheel", (e) => {
    if (e.ctrlKey || flow()) return; // pinch zoom, or the phone layout
    if (e.target.closest && e.target.closest(".faq details[open] p")) return;
    e.preventDefault();
    const now = performance.now();
    // a trackpad keeps sending events while it coasts: wait for a pause before the next slide
    const gap = now - lastEv;
    lastEv = now;
    if (now < lockUntil) return;
    if (coasting && gap < 160) return;
    coasting = false;
    if (now - accT > 220) acc = 0;
    accT = now;
    acc += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    if (Math.abs(acc) < 35) return;
    const dir = Math.sign(acc);
    acc = 0;
    const next = current + dir;
    if (next < 0 || next >= slides.length) return;
    lockUntil = now + 950;
    coasting = true;
    go(next);
  }, { passive: false });

  addEventListener("keydown", (e) => {
    if (flow() || (e.target.closest && e.target.closest("input,textarea,summary"))) return;
    if (["ArrowDown", "PageDown", " "].includes(e.key)) { e.preventDefault(); go(current + 1); }
    if (["ArrowUp", "PageUp"].includes(e.key)) { e.preventDefault(); go(current - 1); }
    if (e.key === "Home") { e.preventDefault(); go(0); }
    if (e.key === "End") { e.preventDefault(); go(slides.length - 1); }
  });
  for (const a of document.querySelectorAll('a[href^="#"]')) {
    a.addEventListener("click", (e) => {
      const i = slides.findIndex((s) => `#${s.id}` === a.getAttribute("href"));
      if (i < 0) return;
      e.preventDefault();
      if (flow()) slides[i].scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
      else go(i);
    });
  }

  // ---------- hero: an agent working, and the audit trail filling in ----------
  const cursor = document.getElementById("heroCursor");
  const click = document.getElementById("heroClick");
  const log = document.getElementById("heroLog");
  const rows = document.getElementById("heroRows").children;
  const url = document.querySelector("#heroScreen .url");
  const script = [
    { x: 600, y: 80, act: "desktop_browser", detail: "goto /billing/invoices", url: "https://dashboard.example.com/billing/invoices" },
    { x: 140, y: 210, act: "desktop_browser", detail: "read · 3 KPIs, 1 chart" },
    { x: 420, y: 455, act: "desktop_click", detail: "INV-2042 · Acme Corp", row: 1 },
    { x: 560, y: 497, act: "desktop_click", detail: "INV-2043 · overdue", row: 2 },
    { x: 700, y: 120, act: "request_human", detail: "Approve reminder email?", human: true },
    { x: 300, y: 330, act: "desktop_file", detail: "write ~/reports/dec.csv" },
    { x: 760, y: 26, act: "desktop_snapshot", detail: "create · before-send" },
  ];
  let step = 0;
  const stamp = () => new Date().toTimeString().slice(0, 8);
  const addLog = (s) => {
    const e = document.createElement("div");
    e.className = `e${s.human ? " human" : ""}`;
    e.innerHTML = `<span class="t">${stamp()}</span><b>${s.human ? "agent → you" : "agent"}</b><span class="x">${s.act} · ${s.detail}</span>`;
    log.prepend(e);
    while (log.children.length > 7) log.lastChild.remove();
  };
  const heroTick = () => {
    const s = script[step++ % script.length];
    cursor.style.left = `${s.x}px`;
    cursor.style.top = `${s.y}px`;
    setTimeout(() => {
      click.style.left = `${s.x + 4}px`;
      click.style.top = `${s.y + 4}px`;
      click.classList.remove("go"); void click.offsetWidth; click.classList.add("go");
      [...rows].forEach((r, i) => r.classList.toggle("hl", i === s.row));
      if (s.url) url.textContent = s.url;
      addLog(s);
    }, 1150);
  };
  for (let i = 0; i < 4; i++) addLog(script[(i + 3) % script.length]);
  if (!reduce) setInterval(heroTick, 2600);

  // ---------- console: the session lights up node by node ----------
  const nodes = [...document.querySelectorAll("#console .node[data-step]")];
  const flows = [...document.querySelectorAll("#flowLive .flow")];
  const ok = document.getElementById("flowOk");
  let fstep = 0;
  const flowTick = () => {
    const k = fstep++ % 7;
    nodes.forEach((n) => n.classList.toggle("hot", Number(n.dataset.step) === Math.min(k, 4) && k < 5));
    flows.forEach((f, i) => f.classList.toggle("go", i < k));
    ok.classList.toggle("go", k >= 5);
  };
  flowTick();
  if (!reduce) setInterval(flowTick, 1300);

  // ---------- use cases: highlight one card at a time ----------
  const depts = [...document.querySelectorAll("#uses .dept")];
  let d = 0;
  if (!reduce) setInterval(() => { d = (d + 1) % depts.length; depts.forEach((x, i) => x.classList.toggle("on", i === d)); }, 2800);
  depts.forEach((x, i) => x.addEventListener("mouseenter", () => { d = i; depts.forEach((y, j) => y.classList.toggle("on", j === i)); }));

  // ---------- connect: light along every road ----------
  const ns = "http://www.w3.org/2000/svg";
  const lines = document.getElementById("roadLines"), dotsG = document.getElementById("roadDots");
  const roads = [...document.querySelectorAll('.roads path[id^="rd"]')];
  roads.forEach((base, idx) => {
    const i = idx + 1;
    const c = document.createElementNS(ns, "path");
    c.setAttribute("d", base.getAttribute("d"));
    c.setAttribute("class", "c");
    lines.append(c);
    if (reduce) return;
    for (let k = 0; k < 3; k++) {
      const dot = document.createElementNS(ns, "circle");
      dot.setAttribute("r", "4.5");
      const m = document.createElementNS(ns, "animateMotion");
      m.setAttribute("dur", `${2.6 + (i % 3) * 0.5}s`);
      m.setAttribute("repeatCount", "indefinite");
      m.setAttribute("begin", `${-k * 0.9 - i * 0.2}s`);
      const mp = document.createElementNS(ns, "mpath");
      mp.setAttribute("href", `#${base.id}`);
      m.append(mp);
      dot.append(m);
      dotsG.append(dot);
    }
  });
})();

// copy the install command
for (const b of document.querySelectorAll("[data-copy]")) {
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); } catch { return; }
    b.classList.add("done");
    setTimeout(() => b.classList.remove("done"), 1600);
  });
}

// tutorial video in a lightbox
(() => {
  const box = document.getElementById("tutorial");
  const video = document.getElementById("tutVideo");
  if (!box || !video) return;
  let back = null;
  const open = (e) => {
    e?.preventDefault();
    back = document.activeElement;
    box.hidden = false;
    requestAnimationFrame(() => box.classList.add("open"));
    video.play().catch(() => {});
    box.querySelector(".lb-close").focus();
  };
  const close = () => {
    video.pause();
    box.classList.remove("open");
    setTimeout(() => { box.hidden = true; }, 250);
    back?.focus?.();
  };
  for (const el of document.querySelectorAll("[data-video]")) {
    el.addEventListener("click", open);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") open(e); });
  }
  box.querySelector(".lb-close").addEventListener("click", close);
  box.addEventListener("click", (e) => { if (e.target === box) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !box.hidden) close(); });
  if (location.hash === "#tutorial") open();
})();

// plans by holding: fill in the thresholds, and let a wallet check its tier
(() => {
  const status = document.getElementById("walletStatus");
  const buttons = document.querySelectorAll("[data-wallet]");
  if (!buttons.length) return;
  let holder = null;
  const say = (html, err = false) => { if (!status) return; status.innerHTML = html; status.classList.toggle("err", err); };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  fetch("/site/holder.json").then((r) => (r.ok ? r.json() : null)).then((h) => {
    if (!h) return;
    holder = h;
    // hero CA bar: the contract, once it is set
    const caBar = document.querySelector(".ca-bar"), caAddr = document.getElementById("caAddr"), caCopy = document.getElementById("caCopy");
    if (caBar && h.token && /^0x[0-9a-fA-F]{40}$/.test(h.token)) {
      caBar.classList.add("set");
      caAddr.textContent = h.token;
      caAddr.title = h.token;
      caCopy.hidden = false;
      caCopy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(h.token); } catch { return; }
        caCopy.classList.add("done");
        setTimeout(() => caCopy.classList.remove("done"), 1600);
      });
    }
    for (const el of document.querySelectorAll("[data-h]")) {
      const k = el.dataset.h;
      if (k === "symbol") el.textContent = "$" + h.symbol;
      else if (k === "proUsd" || k === "teamUsd") el.textContent = "$" + h[k];
    }
  }).catch(() => {});

  const units = (raw, decimals) => {
    const base = 10n ** BigInt(decimals);
    return Number(raw / base) + Number(raw % base) / Number(base);
  };
  const tierOf = (usd, h) => (usd + 0.005 >= h.teamUsd ? "Team" : usd + 0.005 >= h.proUsd ? "Pro" : "Free");
  // the token's price: fixed in holder.json, or the most liquid DexScreener pair
  const priceOf = async (h) => {
    if (Number(h.priceUsd) > 0) return Number(h.priceUsd);
    const r = await fetch("https://api.dexscreener.com/latest/dex/tokens/" + h.token);
    if (!r.ok) throw new Error("price service answered " + r.status);
    const pairs = ((await r.json()).pairs || []).filter((p) => (p.baseToken?.address || "").toLowerCase() === h.token.toLowerCase() && Number(p.priceUsd) > 0);
    if (!pairs.length) throw new Error("no market price for $" + h.symbol + " yet");
    pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
    return Number(pairs[0].priceUsd);
  };

  async function check() {
    const eth = window.ethereum;
    if (!eth) return say("No wallet found in this browser. Install MetaMask, Rabby or another wallet extension, then try again.", true);
    if (!holder || !holder.token || !holder.chainId) {
      return say("The <b>$" + esc(holder?.symbol || "SIETCH") + "</b> contract is not set on this site yet. Holding unlocks Pro and Team in your Sietch console as soon as it is.");
    }
    try {
      say("Waiting for your wallet…");
      const [address] = await eth.request({ method: "eth_requestAccounts" });
      const chainHex = "0x" + Number(holder.chainId).toString(16);
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
      } catch (e) {
        if (e && e.code === 4902 && holder.rpcUrl) {
          await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: chainHex, chainName: holder.chainName || "Chain " + holder.chainId, rpcUrls: [holder.rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 } }] });
        } else throw e;
      }
      const data = "0x70a08231" + address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
      const out = await eth.request({ method: "eth_call", params: [{ to: holder.token, data }, "latest"] });
      const raw = BigInt(out && out !== "0x" ? out : "0x0");
      const tokens = units(raw, holder.decimals);
      const usd = tokens * (await priceOf(holder));
      const tier = tierOf(usd, holder);
      const amount = tokens.toLocaleString(undefined, { maximumFractionDigits: 2 });
      const worth = "$" + usd.toLocaleString(undefined, { maximumFractionDigits: 2 });
      const who = address.slice(0, 6) + "…" + address.slice(-4);
      say(tier === "Free"
        ? who + " holds " + amount + " $" + esc(holder.symbol) + " (" + worth + "). Pro starts at <b>$" + holder.proUsd + "</b>."
        : who + " holds " + amount + " $" + esc(holder.symbol) + " (" + worth + "): that is <b>" + tier + "</b>. Run <b>npx sietch-mcp</b> and connect the same wallet in your console to unlock it.");
    } catch (e) {
      say(e && e.code === 4001 ? "You closed the wallet request." : "Could not read the wallet: " + esc((e && e.message) || e), true);
    }
  }
  for (const b of buttons) b.addEventListener("click", check);
})();
