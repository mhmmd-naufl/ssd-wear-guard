# SSD Wear Guard

Guardrail untuk agen AI yang **meminimalisir risiko degradasi/kerusakan SSD** akibat penulisan data tak terkontrol — log runaway, cache menumpuk, build berulang, copy proyek besar, dan proses background yang tidak dihentikan.

Skill ini bersifat **auto-enforced**: agen yang sudah menginstall skill ini akan otomatis menjalankan pemeriksaan dan pelaporan tanpa perlu disuruh manual oleh user.

## Struktur

```
ssd-wear-guard/
├── SKILL.md              # Aturan utama + wajib (agent policy)
├── checklist.md          # Checklist before/during/after yang bisa dicentang
├── scripts/
│   └── guard.mjs         # Tool deteksi & batasi tulisan ke SSD
└── README.md             # File ini
```

## Cara install

Skill tinggal dipindah/di-copy ke lokasi skill agenmu, contoh:

| Agen | Lokasi install |
|------|---------------|
| OpenCode | `~/.opencode/skills/ssd-wear-guard/` |
| Cursor | `.cursor/rules/ssd-wear-guard.mdc` (isi `SKILL.md`) |
| Cline | `.cline/skills/ssd-wear-guard/` |
| Windsurf | `.windsurf/skills/ssd-wear-guard/` |

Untuk agen custom: inject isi `SKILL.md` ke system prompt, dan register path `scripts/guard.mjs` agar bisa dipanggil.

Prasyarat:
- Node.js (18.17+, tidak ada dependency eksternal)
- Working directory yang mau dijaga bisa di-scan

## Cara pakai (user: plug-and-play)

User tidak perlu mengetik perintah. Agennya yang paham dan menjalankan:

```text
Sebelum task berat:
node "C:/Users/ASUS/.opencode/skills/ssd-wear-guard/scripts/guard.mjs" pre

Setelah task:
node "C:/Users/ASUS/.opencode/skills/ssd-wear-guard/scripts/guard.mjs" post
```

Jika agen mengikuti `SKILL.md`, dua perintah di atas **otomatis dijalankan** oleh agen setiap ada operasi write berat.

## Perintah `guard.mjs`

| Perintah | Fungsi |
|----------|--------|
| `pre` | Cek ruang disk + simpan baseline ukuran folder kerja. Blokir (exit 2) jika ruang < 15%. |
| `post` | Bandingkan baseline, flag growth ≥ 500 MB, flag file log/data ≥ 100 MB. |
| `check` | Gerbang cepat: hanya cek ruang disk vs threshold. |
| `scan` | Sekali jalan: daftar file terbesar + file log/data besar di folder kerja. |

Exit code:
- `0` — aman
- `1` — peringatan (growth besar / ada file log besar / ruang di bawah 20%)
- `2` — blokir (ruang di bawah 15%)

## Flag opsional

```
--dir <path>        folder kerja (default: cwd)
--warnGB <n>        ambang peringatan (default 20)
--stopGB <n>        ambang blokir (default 15)
--bigFileMB <n>     ambang file log/data besar (default 100)
--suspiciousMB <n>  ambang growth sesi (default 500)
--maxFiles <n>      batas scan (default 200000)
--skip "a,b,c"      folder yang di-skip (default: node_modules,.git,dist,build,.next,__pycache__,.venv,.cache)
```

Contoh:

```bash
node guard.mjs pre --dir "C:\Projects\app" --stopGB 10
node guard.mjs post --suspiciousMB 1000
```

## Yang skill ini tangani (case asal)

| Risiko | Cara ditangani |
|--------|----------------|
| Log runaway (infinite loop) | Deteksi file `.log`/`.out` besar + flag growth sesi |
| Cache/build menumpuk | Threshold ruang disk + baseline comparison |
| Operasi berat saat SSD hampir penuh | Gerbang `check`/`pre` blokir di < 15% |
| Proses background tak berhenti | Aturan skill: timeout, stop watcher/server, cleanup |
| Copy proyek berulang | Aturan: satu folder kerja, hindari duplikasi besar |

## Batasan

- Skill ini **meminimalisir risiko**, bukan menjamin SSD tidak aus. Ia tidak menggantikan batas fisik endurance (TBW).
- Deteksi berbasis ukuran file & ruang disk, bukan pembacaan S.M.A.R.T. langsung. Untuk S.M.A.R.T., tetap pakai CrystalDiskInfo (Windows) atau smartctl (Linux/macOS).
- Skill tidak bisa menghentikan proses di luar kendali agen.
