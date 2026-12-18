for (const b of document.querySelectorAll("[data-copy]")) {
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); } catch { return; }
    b.textContent = "Copied";
    setTimeout(() => (b.textContent = "Copy"), 1500);
  });
}
