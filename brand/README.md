# Sietch brand kit

| Folder / file | Isi |
|---|---|
| `logo/sietch-mark.svg` | Logo (vektor), latar transparan |
| `logo/sietch-mark-{64,256,512,1024}.png` | Logo PNG transparan |
| `logo/sietch-avatar-{400,1000}.png` | Foto profil: logo di latar gelap dengan cahaya senja |
| `logo/sietch-wordmark-dark.png` / `-light.png` | Logo + tulisan "Sietch", untuk latar gelap / terang |
| `banner/x-1500x500.png` | Header X / Twitter |
| `banner/linkedin-1584x396.png` | Banner LinkedIn |
| `banner/github-1280x640.png` | Social preview repo / Open Graph |
| `banner/*@2x.png` | Versi resolusi ganda |
| `bio.md` | Bio dan teks profil per platform |

Warna: senja `#c4cad4 → #f05a40 → #ec3127`, matahari `#ffb81f`, emas `#e9b46c`, latar `#0b0907`.
Font: Newsreader (judul), Inter (teks), IBM Plex Mono (kode, domain).

Bikin ulang: `pnpm tsx scripts/brand-logo.ts` dan `pnpm tsx scripts/brand-banner.ts`.
