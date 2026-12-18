# sietch-mcp — engine

Engine untuk **desktop cloud yang persisten buat AI agent**. Agent (Claude, Cursor, Codex, ChatGPT, Gemini, …) nyambung lewat **satu endpoint MCP**. Orangnya nonton layar dari browser dan bisa ambil alih kapan aja. Semua aksi masuk audit log.

```
agent (MCP client) ──POST /mcp──┐
                                 ├─► Engine ──► Runtime ──► desktop (local: folder + Chrome / docker: container Linux)
orang (browser)  ──/api, /vnc───┘    gate: start/resume · takeover lock · kuota · audit · antrean per desktop
```

| Halaman | Isi |
|---|---|
| `/` | Landing page (6 slide, `web/landing/`) |
| `/console` | Console: layar live, ambil alih, bantuan, snapshot, audit |
| `/auth/login` | Masuk pakai kode 6 digit lewat email |
| `/mcp` | Endpoint MCP (OAuth atau token `kd_`) |
| `/docs` | Cara nyambungin client |


## Website publik

https://sietch.works: landing + docs statis (nginx di VPS, TLS Let's Encrypt, auto-renew). Engine-nya tetap jalan di komputer tiap user. Update situs: `bash scripts/deploy-site.sh` (build `site-dist/` lalu upload). Link "My console" di situs publik mengarah ke `http://localhost:8787/console` milik user sendiri.

## Pakai di komputer sendiri (tiap user)

Jalan di **Windows, macOS, dan Linux**. Butuh Node.js 22.13+ dan browser keluarga Chromium: dicari berurutan Google Chrome → Microsoft Edge → Chromium → Brave (atau `--chrome <path>`). Di Linux tanpa layar (server), link masuk dicetak di terminal; buka lewat SSH tunnel `ssh -L 8787:localhost:8787 host`.

```
npx sietch-mcp          # atau: npm i -g sietch-mcp lalu: sietch
```

- Console kebuka di browser, langsung masuk. Data tersimpan di `~/.sietch` (ubah pakai `SIETCH_HOME`).
- Server cuma dengerin `127.0.0.1` dan nolak Host selain localhost, jadi komputer lain atau web lain nggak bisa nyentuh.
- Satu akun saja (pemilik komputer). Nggak ada login email: `sietch open` bikin link masuk sekali pakai.
- `sietch connect` bikin token dan nampilin config siap tempel buat Claude Code, Cursor, Claude Desktop.
- `sietch token [nama]` bikin token baru. Cabut token di console.
- Opsi: `--port`, `--headed` (tampilkan jendela browser agent), `--allow-shell` (agent boleh jalanin perintah di komputer ini, default mati), `--chrome <path>`.

CI (`.github/workflows/ci.yml`) ngetes Windows, macOS, Linux × Node 22.13 dan 24: tes lengkap plus install paket dan start seperti user.

Bikin paketnya: `npm pack` (otomatis `npm run build` ke `dist/`). Install dari file: `npm i -g ./sietch-mcp-0.1.0.tgz`.

## Jalanin (dev, Windows/Mac/Linux)

```bash
pnpm install
cp .env.example .env            # opsional; default RUNTIME=local
pnpm user:create nama           # cetak token kd_... SEKALI, simpan
pnpm dev                        # http://localhost:8787
```

- Console: `http://localhost:8787/console`. Masuk pakai email (di dev, kodenya dicetak di log server) atau tempel token.
- MCP: `http://localhost:8787/mcp`.

Nyambungin client:

```bash
# client yang support OAuth (Claude Code, Claude Desktop/claude.ai, ChatGPT, Cursor, ...):
claude mcp add --transport http desk https://domain-lu/mcp
#   → browser kebuka, masuk pakai email, klik Allow, selesai

# script / client tanpa OAuth:
claude mcp add --transport http desk http://localhost:8787/mcp --header "Authorization: Bearer kd_..."
```

Connector claude.ai dan ChatGPT butuh URL HTTPS publik, jadi pakai setup di bagian Deploy.

## Coba end-to-end (lokal)

1. `pnpm dev`, buka `http://localhost:8787`, klik **Start for free**, masuk pakai email (kodenya muncul di log server).
2. Di console: **Start desktop**, lalu di panel *Connect your agent* klik **Create token**.
3. Jalankan agent contoh: `SIETCH_TOKEN=kd_... pnpm tsx scripts/agent-demo.ts https://news.ycombinator.com`
   Agent buka situs, baca, nulis `notes/visit.md`, ambil screenshot, lalu minta bantuan. Klik **Done** di console biar dia selesai.
4. Coba **Take control**: klik di layar dan ketik di bar bawah; aksi agent ditolak sampai kontrol dibalikin.

Token buat akun yang sudah ada (admin): `pnpm tsx scripts/issue-token.ts email@domain [label]`.

## Login & OAuth

| | Detail |
|---|---|
| Discovery | `401` + `WWW-Authenticate: resource_metadata=…` → `/.well-known/oauth-protected-resource/mcp` → `/.well-known/oauth-authorization-server` |
| Registrasi client | Dinamis (RFC 7591) di `/register` |
| Login orang | Kode 6 digit ke email, berlaku 10 menit, maks 5 kode/jam, 5 kali salah → kode hangus |
| Persetujuan | Halaman Allow/Deny dengan token CSRF; POST dari origin lain ditolak |
| Kode otorisasi | Sekali pakai, 5 menit, PKCE S256 wajib |
| Token | Access 1 jam, refresh 30 hari dan dirotasi tiap dipakai. Refresh lama dipakai lagi → seluruh grant dicabut |
| Resource | Token terikat ke URL `/mcp` (RFC 8707); token buat resource lain ditolak |
| Penyimpanan | Semua kode, token, dan sesi disimpan sebagai hash SHA-256 |
| Email | Tanpa `MAIL_WEBHOOK_URL`: kode dicetak di log. Dengan: kode di-POST `{to, subject, text}` ke URL itu (sambungin ke Resend/Postmark/SES) |
| Daftar | `ALLOW_SIGNUP=1` email baru langsung jadi akun; `0` cuma akun yang udah ada |

## Runtime

| | `local` (dev) | `docker` (produksi) |
|---|---|---|
| Desktop | folder `.data/desktops/<id>` + profil Chrome sendiri | 1 container per desktop dari `desktop/Dockerfile` |
| "Layar" | tab aktif browser (1280×800) | Xvfb `:99` 1440×900 + Openbox |
| Isolasi | **nggak ada** | container, `--cap-drop ALL`, `no-new-privileges`, 2 CPU, 1,5 GB RAM |
| `desktop_shell` | mati, kecuali `LOCAL_ALLOW_SHELL=1` (jalan di mesin server!) | bash di dalam container |
| Live view | screenshot tiap detik | noVNC lewat proxy `/vnc` |
| Persisten | folder + profil Chrome | volume `kd-<id>-home` |
| Snapshot | copy folder | tar volume ke `kd-snapshots` |
| Diuji | ✅ dengan Chrome beneran | ❌ belum (mesin ini nggak ada Docker) |

Pakai docker:

```bash
docker build -t sietch-desktop:latest desktop/
RUNTIME=docker pnpm start
```

## Tool MCP

| Tool | Fungsi | Diblokir saat takeover |
|---|---|---|
| `desktop_status` | status, kuota, takeover, help request; nggak nyalain desktop, nggak dihitung kuota | – |
| `desktop_screenshot` | PNG layar | – |
| `desktop_click` | klik di koordinat | ✅ |
| `desktop_type` | ketik teks / tombol (`Control+L`); `secret:true` → log cuma panjangnya | ✅ |
| `desktop_shell` | jalanin perintah, timeout, output dipotong 64 KiB | ✅ |
| `desktop_file` | baca/tulis file (UTF-8 atau base64) | tulis ✅ |
| `desktop_browser` | tabs, open, goto, click, fill, press, read, screenshot, back, close | yang ngubah ✅ |
| `desktop_ui` | accessibility tree (local: ARIA tab; docker: AT-SPI + koordinat) | – |
| `desktop_snapshot` | list, create, restore, delete | create/restore/delete ✅ |
| `desktop_pause` | pause sekarang | – |
| `request_human` | minta orang beresin 2FA/captcha/SSO/passkey | – |
| `check_human_status` | pending / resolved / declined / expired | – |
| `submit_code` | ketik kode OTP buat request yang pending; kode nggak masuk log | ✅ |

## Aturan engine (semua lewat `Engine.call`)

| Aturan | Detail |
|---|---|
| Lazy start | Tool yang butuh mesin otomatis nyalain / resume desktop |
| Satu-satu | Aksi di satu desktop jalan berurutan; pause/snapshot nggak bisa nabrak klik |
| Takeover | Selama orang pegang kontrol, aksi agent yang ngubah ditolak (tetap ke-log). Baca tetap boleh. Takeover habis sendiri setelah `TAKEOVER_MAX_MINUTES` |
| Kuota | `DAILY_CALL_LIMIT` call agent per hari UTC. `desktop_status` dan aksi orang nggak dihitung |
| Idle pause | Nganggur `IDLE_PAUSE_MINUTES` → pause (disk tetap, proses & tab hilang). Nggak pernah pause selama takeover |
| Audit | Tepat 1 baris per aksi, sukses atau gagal. Password, OTP, nilai `fill`, teks ketikan orang → disensor. Dihapus setelah `AUDIT_RETENTION_DAYS` |
| Token | Disimpan sebagai hash SHA-256; ditampilkan sekali |
| Console | Token ditukar cookie HttpOnly `SameSite=Strict` 30 menit buat SSE dan VNC |

## Deploy (1 VPS Linux)

```bash
docker build -t sietch-desktop:latest desktop/
cd deploy && DOMAIN=desk.domain-lu.com docker compose up -d --build
docker compose exec engine node_modules/.bin/tsx scripts/create-user.ts nama nama@email.com
```

Caddy ngurus HTTPS otomatis. Engine jalan dengan network host dan socket Docker (anggap setara root di host).

## Landing page

`web/landing/`: `index.html`, `landing.css`, `landing.js`, gambar di `img/`.

- Tiap slide panggung 2576×1449 (ukuran frame gambar) yang di-scale pas satu layar, jadi teks dan panel HTML jatuh tepat di posisi yang sama dengan gambarnya.
- Satu gesture scroll / tombol panah = satu slide. Slide bawah mengecil dan meredup waktu slide berikutnya naik.
- Gambar asli ada di `web/art-src/`: `<nama>.jpg` mockup, `<nama>.bg.jpg` background bersih (hero, usecases, faq).
- `node scripts/clean-art.mjs [nama]` bikin `web/landing/img/*.webp`: pakai background bersih kalau ada (posisinya dicari pakai `node scripts/align-bg.mjs <nama>`); kalau nggak ada, huruf bawaan mockup dihapus per goresan. Semua gambar dilebarin 451 px kiri-kanan biar layar lebar sampai ~2,4:1 keisi penuh.
- Buka `/?ref` buat overlay gambar asli di atas halaman (cek posisi), `/?ref=solo` buat gambar asli aja. Cuma aktif kalau `NODE_ENV` bukan `production`.
- Layout dibuat buat layar desktop/laptop. Di HP masih ke-scale kecil (belum ada versi mobile).

## REST (buat console)

`GET|POST /api/tokens`, `DELETE /api/tokens/:id` (token API, ditampilkan sekali) · `GET /api/desktop` · `POST /api/desktop/start|pause` · `POST /api/takeover {hold}` · `GET /api/desktop/screen.png` · `POST /api/desktop/input` (cuma saat takeover) · `GET /api/audit` · `GET /api/help`, `POST /api/help/:id {outcome}` · `GET|POST /api/snapshots`, `POST /api/snapshots/:id/restore`, `DELETE /api/snapshots/:id` · `POST /api/view-session` · `GET /api/events` (SSE) · `/vnc/*` (noVNC)

## Tes

```bash
pnpm typecheck
pnpm test        # engine (runtime palsu), MCP lewat HTTP, OAuth end-to-end, runtime local dengan Chrome beneran
```

## Belum ada (urutan berikutnya)

1. **Uji runtime docker** di host Linux; scheduler multi-host (sekarang 1 server = semua desktop).
2. Egress firewall per desktop, batas disk per volume.
3. Billing/plan per user (sekarang limit global dari env); harga di landing masih contoh.
4. Team: nonton desktop teman, serah-terima kontrol.
5. Landing versi mobile.
