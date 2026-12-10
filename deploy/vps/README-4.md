# Admin panel xavfsizligi — runbook, 4-qism (11-bosqich)

> 1-qism: [README.md](README.md) (0–6), 2-qism: [README-2.md](README-2.md) (7–14), DB rollari: [README-3.md](README-3.md).
> Bu qism: 15–17-qadamlar. Kim bajaradi: **ega** (sherik bilan). D-98 bo‘yicha admin panel **VPN’siz**, istalgan qurilmadan
> ochiladi; WireGuard faqat SSH uchun qoladi (README.md 4-qadam). Tarmoq qoidasi: `../proxy/Caddyfile`, `../proxy/README.md` §6;
> regressiya testi: `../proxy/admin-public-test.sh`.

---

## 15. Admin panel ochiq internetda — nima himoya qiladi

`https://admin.ggpin.uz` ni har kim ochishi mumkin. Himoya qatlamlari:

1. **Proxy (Caddy):** admin nomida faqat SPA, `/api/v1/admin`, `/api/v1/admin/*` va `/api/v1/health/live`; boshqa har `/api` yo‘li
   (buyurtmalar, readiness, webhook, boshqa harf registri, dot-segment) — 404. Body: admin API 1 MB, SPA 64 KB.
2. **Kirish:** faqat Telegram orqali; kod faqat `ADMIN_TELEGRAM_IDS` dagi va faol `AdminUser` ga keladi (docs/09). Telegram akkauntining
   o‘zi — asosiy kalit, shuning uchun **16-qadam majburiy**.
3. **Sessiya:** qisqa (`fix/admin-login-alert` bilan 4 soat mutlaq, User-Agent’ga bog‘langan; IP o‘zgarsa alert); har so‘rovda
   allowlist qayta tekshiriladi. Katta pul amallarida — bot kodi (OTP; u ham Telegram orqali keladi, mustaqil faktor emas).
4. **Kuzatuv:** admin kirishi haqida egaga Telegram xabari; kirish yo‘llarida rate limit (API, mijozning haqiqiy IP’si bo‘yicha).
   AuditLog’dagi `ip` — endi mijozning **ochiq IP’si** (avval WG manzili edi).
5. **Qolgan xavf:** fishing (soxta sayt kodni so‘rab, uni haqiqiy panelga uzatadi). Bot xabari kod faqat `https://admin.ggpin.uz` uchun
   ekanini aytadi: kodni **faqat** shu manzil ochiq turgan oynaga kiriting, havola orqali kelgan boshqa sahifaga hech qachon.
6. **Panelni faqat saqlangan `https://admin.ggpin.uz` xatcho‘pidan (bookmark) oching** — qidiruv, xabar yoki e-mail’dagi havoladan
   emas. Domen hali HSTS preload ro‘yxatida yo‘q: xatcho‘p `https://` bilan saqlanadi, manzil satrida harflar tekshiriladi.

**CLI qatori** (16- va 17-qadamlar uchun; README-2 7-qadamdagi bilan bir xil, VPS’da SSH orqali):

```bash
O="sudo --preserve-env=SSH_CONNECTION docker compose -p ggpin --env-file /etc/ggpin/compose.env exec -e SSH_CONNECTION -e SUDO_USER api node dist/cli/ops-cli.js"
```

---

## 16. Telegram ikki bosqichli tekshiruv (Two-Step Verification) — majburiy

**Tartib:** avval 2FA, keyin `admin:add`, oxirida `ADMIN_TELEGRAM_IDS`. 2FA yoqilmagan akkaunt ID’si ro‘yxatga **qo‘shilmaydi**
(server buni tekshira olmaydi — ega yuzma-yuz ko‘rib tasdiqlaydi).

Admin bo‘ladigan odam o‘z telefonida:

1. Telegram → **Settings → Privacy and Security → Two-Step Verification** → **Set Password**. Parol: kamida 12 belgi, boshqa joyda
   ishlatilmagan; maslahat (hint) parolni ochib bermasin.
2. **Recovery email** — albatta qo‘yiladi va tasdiqlanadi (pochtaning o‘zida ham 2FA bo‘lsin).
3. **Settings → Devices:** tanish bo‘lmagan har sessiya — **Terminate**. «Automatically terminate old sessions» — 1 hafta yoki 1 oy.
4. **Settings → Privacy and Security → Passcode Lock** (ilova qulfi) va telefonning ekran qulfi (PIN yoki biometrik) yoqilgan.

Ega tekshiradi (yuzma-yuz, admin telefonida): Two-Step Verification — **On**, recovery email tasdiqlangan, Devices’da ortiqcha sessiya
yo‘q. Shundan keyin VPS’da (`$O` — 15-qadam oxiridagi CLI qatori):

```bash
$O admin:add --telegram-id <id> --name <ism> --role OPERATOR --reason "2FA yuzma-yuz tekshirildi, <sana>" --operator <ism>
```

va ID `api.env` dagi `ADMIN_TELEGRAM_IDS` ga (`env-set.sh`, SECRETS.md), api qayta yaratiladi. Mavjud adminlar uchun ham shu tekshiruv
**bir marta** o‘tkaziladi — panel ochiq internetga chiqadigan relizdan oldin; 2FA yo‘q admin — 2FA yoqilguncha `admin:deactivate`.
Kimdir 2FA’ni o‘chirsa yoki parolini boshqaga aytsa — 17-qadam.

---

## 17. Shubhali kirish xabari yoki qurilma yo‘qoldi

**Qachon:** egaga admin kirishi haqida xabar keldi, lekin o‘sha admin kirmagan (yoki vaqt, qurilma, IP/mamlakat tanish emas); admin
telefoni yoki kompyuteri yo‘qoldi, o‘g‘irlandi, almashtirildi; admin Telegram’ida notanish sessiya ko‘rindi. Darhol, shu tartibda
(admin o‘zi yoki boshqa sherik; `$O` — 15-qadam oxiridagi CLI qatori):

1. **Akkauntni o‘chirish (birinchi):** `$O admin:list` → `adminId`; keyin
   `$O admin:deactivate <adminId> --reason "Shubhali kirish xabari, sessiyalar yopildi" --operator <ism>` (sabab 10–500 belgi). Bu
   akkauntni o‘chiradi va uning **barcha admin sessiyalarini** tugatadi (boshqa qurilmalardagisini ham). `--confirm-last-owner` faqat
   boshqa faol OWNER qolmasa kerak (CLI o‘zi aytadi). Hujumchi ega akkauntida bo‘lsa ham bu buyruq ishlaydi: CLI faqat SSH orqali
   (WireGuard + kalit), panel orqali emas.
2. **Telegram paroli:** admin (boshqa, ishonchli qurilmadan) Settings → Privacy and Security → Two-Step Verification → **Change
   Password**; recovery email to‘g‘riligini tekshiradi (hujumchi almashtirgan bo‘lishi mumkin).
3. **Telegram sessiyalari:** Settings → Devices → **Terminate All Other Sessions**; yo‘qolgan qurilma ro‘yxatda qolsa — uni ham. SIM
   yo‘qolgan bo‘lsa — operatorda bloklanadi va qayta chiqariladi (SMS kod orqali akkauntni egallashning oldini olish).
4. **Tekshiruv:** AuditLog’da shu admin amallari (xabar vaqtidan biroz oldindan beri) — kutilmagan qaytarish, tuzatish, sozlama
   o‘zgarishi bormi; `ip` ustuni (ochiq IP) adminning odatdagi manzillari bilan solishtiriladi. Pul amali bo‘lgan bo‘lsa — SECRETS.md
   4-bo‘lim tartibida, kerak bo‘lsa sirlar almashtiriladi.
5. **Qurilma yo‘qolgan bo‘lsa, qo‘shimcha:** README-2 13-qadam (SSH kaliti, WireGuard peer’i, sudo paroli, Hostinger kirishi). Admin
   panel uchun tarmoq darajasida boshqa qadam yo‘q: panel qurilmaga yoki IP’ga bog‘lanmagan.
6. **Qayta yoqish:** 2–5 tugagach va 16-qadam tekshiruvi qayta o‘tgach —
   `$O admin:reactivate <adminId> --reason "Parol va sessiyalar almashtirildi, 2FA tekshirildi" --operator <ism>`. Eski sessiyalar
   baribir tugatilgan: admin qaytadan kiradi. Odam umuman chiqib ketsa — reactivate o‘rniga ID `ADMIN_TELEGRAM_IDS` dan olinadi
   (SECRETS.md, «Admin panel»).

Xabar soxta signal bo‘lib chiqsa ham (admin o‘zi kirgan, lekin aytmagan) — 1-band baribir bajariladi, keyin 6-band: tekshirilmay
qolgan bitta haqiqiy o‘g‘irlik barcha soxta signallardan qimmat.

Davomi: [README.md](README.md) 4-qadam (WireGuard — faqat SSH), [README-2.md](README-2.md) 13-qadam (qurilma yo‘qoldi yoki sherik
chiqdi), [../proxy/README.md](../proxy/README.md) §6 (admin’ga kirish).
