# Sirlar: joylashtirish, almashtirish va oflayn zaxira (11-bosqich, S5)

> Kim bajaradi: **ega** (sherik yonida). Qachon: README-2 12-qadamdan keyin, birinchi `up` dan oldin. DB rollari va Redis
> foydalanuvchilarining birinchi o‘rnatilishi: [README-3.md](README-3.md). Qarorlar: D-52 D3, D-56 (8), D-71, D-73 (7), D-76, D-77.

## 0. Qoidalar

1. **Sir ekranga, buyruq qatoriga, shell tarixiga, logga chiqmaydi.** U yo to‘g‘ridan-to‘g‘ri faylga yaratiladi (`openssl rand ... |
install ...`), yo yashirin so‘rovda kiritiladi (`env-set.sh --tty`, CLI’larning o‘z so‘rovlari), yo root fayldan o‘qiladi.
   `echo <sir>`, `export X=<sir>`, `nano` da sirni ko‘rib yozish — **yo‘q**. Terminal yozuvi (PuTTY/Windows Terminal log, `script`, tmux log) o‘chiq.
2. **Kalitlar Docker secret fayli** (`/etc/ggpin/secrets/`, `0400`, egasi — uni o‘qiydigan **bitta** konteyner uid’i). Compose `file:`
   secret’ida `mode`/`uid` ni e’tiborsiz qoldiradi, shuning uchun xost faylining o‘zi to‘g‘ri bo‘lishi shart (docs/05 runbook 7).
3. **Env fayllar** `/etc/ggpin/<servis>.env`, `0600 root`. Har servis faqat o‘z sirini ko‘radi: `PAY_TOKEN_PEPPER`, `OTP_PEPPER`,
   `TELEGRAM_BOT_TOKEN` (va boshqa JWT/webhook sirlari) **faqat `api.env`** da; hamyon/Fragment — faqat `worker.env` + worker secret’lari;
   bank-feed — faqat `bankfeed.env` + bankfeed secret’i. Ilovalar boot’da begona nomni rad etadi, `preflight.sh` (`preflight-access.sh`,
   `preflight-live.sh`) esa env fayllarni va ishlayotgan konteynerlarning env **nomlarini** tekshiradi.
4. **Shifrlangan blob’lar** (CLI chiqishi) faqat `/run/ggpin-incoming` orqali o‘tadi: `/run` — xost RAM’i (tmpfs), diskka tushmaydi.
   Ko‘chirilgach darhol `shred -u`; bo‘sh qolmasa `preflight.sh` FAIL beradi.
5. **TTY’li CLI’lar** (`ton:encrypt-mnemonic`, `fragment:session-import`, bank-feed login) ishlayotgan servisning ichida emas, **alohida
   bir martalik konteynerda** (`$K run --rm`, log driver `none`) bajariladi: navbat iste’molchilari ishga tushmaydi, konteyner o‘sha image, o‘sha uid, `read_only`,
   `/tmp` tmpfs va o‘sha secret’lar bilan ko‘tariladi, tugagach o‘chadi.
6. **Clipboard (har bir nusxa-joylash: bot token, `TON_API_KEY`, tonapi kaliti, `BANK_FEED_API_HASH`, Fragment cookie, provayder kalitlari).** Ega
   kompyuterida (Windows) oldindan: Sozlamalar → Tizim → Clipboard — **Clipboard history** va **Sync across devices** (bulut sinxroni)
   o‘chiq; clipboard menejerlari (Ditto va h.k.) yopiq. Qiymat manbadan (BotFather, provayder kabineti, my.telegram.org, brauzer) to‘g‘ridan-
   to‘g‘ri yashirin so‘rovga joylanadi; keyin darhol clipboard boshqa matn bilan almashtiriladi va o‘sha sahifada **Clear clipboard data**
   bosiladi (Win+V ro‘yxatida hech narsa qolmasin). Oraliq fayl, notepad yoki messenjer — **yo‘q**.

```bash
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"   # fayllar: compose.env dagi COMPOSE_FILE (-f yo‘q!)
E="sudo bash /opt/ggpin/vps/env-set.sh"          # bitta o‘zgaruvchini ekranga chiqarmay yozadi (usage: --help)
K="$C -f /opt/ggpin/compose.prod.yml -f /opt/ggpin/vps/compose.keytool.yml"   # faqat ggpin-keytool: log driver none (SA S5D-10)
```

## 1. Docker secret fayllari (`/etc/ggpin/secrets/`)

| Fayl                                  | Konteyner | Egasi, mode        | Yaratish                                                                                              | Almashtirish               | Oflayn zaxira                                                        |
| ------------------------------------- | --------- | ------------------ | ----------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| `wallet_enc_key`                      | worker    | `10003:10003` 0400 | 1-buyruq                                                                                              | 4.1                        | Shart emas: tiklash yo‘li — qog‘ozdagi ibora (D-71) + yangi kalit    |
| `fragment_session_enc_key`            | worker    | `10003:10003` 0400 | 1-buyruq                                                                                              | 4.2                        | Shart emas: yangi kalit + Fragment sessiyasini qayta import          |
| `ton_witness_api_key`                 | worker    | `10003:10003` 0400 | 1-buyruq (placeholder), haqiqiy: [SECRETS-TONAPI.md](SECRETS-TONAPI.md) 3                             | SECRETS-TONAPI.md 4        | Shart emas: TON Console’da yangi kalit                               |
| `buypin_api_key`                      | worker    | `10003:10003` 0400 | [SECRETS-BUYPIN.md](SECRETS-BUYPIN.md) 2; bo‘lmasligi mumkin (`off`)                                  | SECRETS-BUYPIN.md 6        | Shart emas: BuyPin kabinetida yangi kalit                            |
| `supplier_seal_key`                   | worker    | `10003:10003` 0400 | [SECRETS-SUPPLIER-SEAL.md](SECRETS-SUPPLIER-SEAL.md) 2–3; bo‘lmasligi mumkin (panel kalitlari o‘chiq) | SECRETS-SUPPLIER-SEAL.md 5 | Yo‘q (Q3): yo‘qolsa yangi juftlik, kalitlar kabinetdan qayta (D-120) |
| `voucher_enc_key`, `voucher_hash_key` | worker    | `10003:10003` 0400 | [SECRETS-VOUCHER.md](SECRETS-VOUCHER.md) 1; bo‘lmasligi mumkin (kartalar o‘chiq)                      | SECRETS-VOUCHER.md 3       | **Shart:** yo‘qolsa sotilgan kodlar ochilmaydi                       |
| `voucher_enc_key_api`                 | api       | `10001:10001` 0400 | SECRETS-VOUCHER.md 1 (`voucher_enc_key` nusxasi)                                                      | SECRETS-VOUCHER.md 3       | Asl nusxaniki yetadi                                                 |
| `bank_feed_enc_key`                   | bankfeed  | `10004:10004` 0400 | 1-buyruq                                                                                              | 4.3                        | To‘plamda (5-bo‘lim); yo‘qolsa — yangi login (runbook 1)             |
| `postgres_password`                   | postgres  | `70:70` 0400       | 1-buyruq                                                                                              | kerak emas                 | Shart emas (pastga qarang)                                           |
| `redis_users.acl`                     | redis     | `999:999` 0400     | README-3 3-qadam                                                                                      | 4.5                        | Parol fayllaridan qayta yasaladi                                     |

1-buyruq — kalit faylga to‘g‘ridan-to‘g‘ri, ekransiz (32 tasodifiy bayt, base64; hamma kalit **har xil** bo‘lishi shart — worker bir xil
kalitni rad etadi). Har fayl **faqat YO‘Q bo‘lsa** yaratiladi, tekshiruv va yozuv bitta root jarayonida (SA S-1): mavjudi — `bor, tegilmadi`;
bo‘sh fayl yoki symlink — `qo‘lda tekshiring` (qayta yaratilmaydi). Ataylab almashtirish — faqat 4.0. `ton_witness_api_key` — `change-me-<rand>` (jonli worker rad etadi; haqiqiysi SECRETS-TONAPI.md 3):

```bash
sudo install -d -m 0700 -o root -g root /etc/ggpin /etc/ggpin/secrets
mk() { sudo bash -c 'p=/etc/ggpin/secrets/$1; if [ -L "$p" ]; then cat >/dev/null; echo "symlink, qo‘lda tekshiring: $1" >&2; elif [ -d "$p" ]; then cat >/dev/null; echo "papka, qo‘lda tekshiring: $1" >&2; elif [ -s "$p" ]; then cat >/dev/null; echo "bor, tegilmadi: $1" >&2; elif [ -e "$p" ]; then cat >/dev/null; echo "bo‘sh, qo‘lda tekshiring: $1" >&2; else install -m 0400 -o "$2" -g "$2" /dev/stdin "$p"; fi' _ "$1" "$2"; }
for f in wallet_enc_key fragment_session_enc_key; do openssl rand -base64 32 | mk "$f" 10003; done
printf 'change-me-%s\n' "$(openssl rand -hex 16)" | mk ton_witness_api_key 10003
openssl rand -base64 32 | mk bank_feed_enc_key 10004
openssl rand -hex 32    | mk postgres_password 70
sudo sh -c "stat -c '%n %a %u:%g' /etc/ggpin/secrets/*"   # hammasi 400, egalari jadvaldagidek (glob root shell’ida: papka 0700)
```

- README-2 12-qadam placeholder’lari ham shu nomlarda va 1-buyruq ularga tegmaydi: birinchi blob shifrlanishidan oldin 4.0 (b) bilan almashtiring.
- `postgres_password` faqat birinchi `initdb` da; superuser keyin faqat konteyner socket’i orqali (`pg_hba.conf`: TCP rad) — zaxira, almashtirish kerak emas.

## 2. Env sirlari

| O‘zgaruvchi                              | Fayl (konteyner)                                                                                                             | Yaratish                                                     | Almashtirish oqibati                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `DATABASE_URL`                           | har biri o‘zi: `api` → `ggpin_api`, `worker` → `ggpin_fulfillment`, `bankfeed` → `ggpin_bankfeed`, `migrate` → `ggpin_owner` | README-3 2-qadam (`--db-url`)                                | 4.4                                                                       |
| `REDIS_URL`                              | `api`/`worker`/`bankfeed` → o‘z ACL foydalanuvchisi; `migrate` da **yo‘q**                                                   | README-3 3-qadam (`--redis-url`)                             | 4.5                                                                       |
| `JWT_ACCESS_SECRET`                      | api                                                                                                                          | `$E /etc/ggpin/api.env JWT_ACCESS_SECRET --random-b64url`    | access token’lar (15 daq) o‘ladi, refresh bilan yangilanadi               |
| `JWT_REFRESH_SECRET`                     | api                                                                                                                          | `--random-b64url`                                            | barcha web sessiyalar tugaydi: qayta OTP login                            |
| `TG_SESSION_SECRET`                      | api                                                                                                                          | `--random-b64url`                                            | Mini App sessiyalari tugaydi: initData bilan avtomatik qayta kirish       |
| `OTP_PEPPER`                             | api                                                                                                                          | `--random-b64url`                                            | yuborilgan OTP kodlar (3 daq) yaroqsiz                                    |
| `PAY_TOKEN_PEPPER`                       | api                                                                                                                          | `--random-b64url`                                            | barcha to‘lov havolalari o‘ladi (docs/05 runbook 8): kam yuklangan vaqtda |
| `TELEGRAM_WEBHOOK_SECRET`                | api                                                                                                                          | `--random-b64url` (base64url = ruxsat etilgan belgilar)      | api qayta yaratilganda `setWebhook` yangi sir bilan chaqiriladi           |
| `TELEGRAM_BOT_TOKEN`                     | api                                                                                                                          | BotFather → `$E /etc/ggpin/api.env TELEGRAM_BOT_TOKEN --tty` | BotFather `/revoke` → yangi token → `--tty` → api qayta yaratiladi        |
| `BETA_ALLOWLIST_TELEGRAM_IDS`            | api; sir emas, lekin majburiy: `BETA_MODE=closed` da bo‘sh yoki `<...>` bo‘lsa api boot to‘xtaydi (D-73 (12))                | beta id’lari, vergul bilan → `--tty`                         | olingan foydalanuvchi `403 BETA_CLOSED`; api qayta yaratiladi             |
| `TON_API_KEY`                            | worker                                                                                                                       | provayder kabineti → `--tty`                                 | provayderda yangi kalit → `--tty` → worker qayta yaratiladi               |
| `TON_MNEMONIC_ENC`                       | worker                                                                                                                       | 3.1 (`ton:encrypt-mnemonic`)                                 | 4.1                                                                       |
| `BANK_FEED_API_ID`, `BANK_FEED_API_HASH` | bankfeed                                                                                                                     | my.telegram.org → `--tty`                                    | yangi ilova = yangi login (4.3)                                           |
| `BANK_FEED_SESSION_ENC`                  | bankfeed                                                                                                                     | 3.3 (login CLI)                                              | 4.3                                                                       |
| `redis_ops_password`                     | xost fayli `/etc/ggpin/redis_ops_password`, root 0400 (faqat preflight)                                                      | README-3 3-qadam                                             | 4.5                                                                       |

Har qiymat har xil (api bir xil sirlarni rad etadi). Env fayl o‘zgargach servis **qayta yaratiladi**:
`$C up -d --force-recreate --no-deps <servis>`. Keyin `sudo bash /opt/ggpin/vps/preflight.sh --expect-running` — `fail=0`. Provayder kalitlari
(Click, Payme, Uzum, Rahmat — D-04) keyinroq, `--tty` bilan `api.env` ga. Bank bot ID’lari root pin fayliga ham yoziladi: README-3 4-qadam.

## 3. Worker kalitlari bilan ishlaydigan CLI’lar (TTY, bir martalik konteyner)

Oldin (README-2 14-qadam 2-band, `preflight.sh` tasdiqlaydi): swap/core dump o‘chiq, `read_only` + `/tmp` tmpfs, kalitlar 0400 o‘z uid’ida. Blob papkasi (RAM, egasi CLI uid’i):

```bash
sudo install -d -m 0700 -o 10003 -g 10003 /run/ggpin-incoming     # bankfeed uchun: -o 10004 -g 10004
```

### 3.1 Server (issiq) hamyon iborasi → `TON_MNEMONIC_ENC` (D-71, E9)

```bash
$K run --rm --no-deps --name ggpin-keytool -v /run/ggpin-incoming:/out worker \
  sh -c 'umask 077; exec node dist/cli/ton-encrypt-mnemonic.js > /out/ton-wallet.env'
```

- 24 so‘z yashirin so‘rovda (ekran, logga chiqmaydi); stdout faylga, so‘rovlar terminalga — yo‘naltirish konteyner **ichida** (`sh -c`). Ibora qog‘ozdan, yuzma-yuz; rasm, bulut, messenjer yo‘q (D-71 (4)).
- `worker.env` da `TON_NETWORK=mainnet` bo‘lishi shart (kalit va tarmoq blob’ga bog‘lanadi).

```bash
sudo grep '^TON_WALLET_ADDRESS=' /run/ggpin-incoming/ton-wallet.env    # ochiq manzil: Tonkeeper’dagi bilan solishtiring
$E /etc/ggpin/worker.env TON_MNEMONIC_ENC --from-env-line /run/ggpin-incoming/ton-wallet.env
$E /etc/ggpin/worker.env TON_WALLET_ADDRESS --from-env-line /run/ggpin-incoming/ton-wallet.env
sudo shred -u /run/ggpin-incoming/ton-wallet.env && sudo rmdir /run/ggpin-incoming
$C up -d --force-recreate --no-deps worker  # /etc/<project>/restore-quarantine bo‘lsa — to‘xtang
```

`FULFILLMENT_DRY_RUN=false` faqat p5 S12 darvozalari, [SECRETS-TONAPI.md](SECRETS-TONAPI.md) §3 «Haqiqiy kalitni yozish» (3b: `source=staged RESULT=PASSED`, negative control bilan) va egasining aniq qarori bilan (docs/10); bu runbook uni o‘zgartirmaydi.

### 3.2 Fragment sessiyasi → `FragmentSession` (E10, faqat E8 dan keyin)

```bash
$K run --rm --no-deps --name ggpin-keytool worker node dist/cli/fragment-session-import.js
```

Brauzerdagi `Cookie` sarlavhasi yashirin so‘rovga joylanadi (ko‘rinmaydi, diskka tushmaydi). Shifrlangan holda DB’ga `ggpin_fulfillment` roli
bilan yoziladi; ekranga faqat kalit fingerprint’i (8 hex) chiqadi — worker boot logidagi bilan bir xil bo‘lishi kerak. Clipboard: 0-bo‘lim 6-band.

### 3.3 Bank-feed login → `BANK_FEED_SESSION_ENC` (E8; docs/05 runbook 1)

Tartib README-2 14-qadamda (eski sessiya yopiladi, blob ko‘chirilmaydi, ikkala sherik yonida). Bu kalit faqat `bankfeed` konteynerida (D-76):

```bash
sudo install -d -m 0700 -o 10004 -g 10004 /run/ggpin-incoming
$K run --rm --no-deps --name ggpin-keytool -v /run/ggpin-incoming:/out bankfeed \
  sh -c 'umask 077; exec node dist/cli/bank-feed-login.js > /out/session.blob'
sudo install -m 0400 -o root -g root /run/ggpin-incoming/session.blob /run/ggpin-incoming/session.root
$E /etc/ggpin/bankfeed.env BANK_FEED_SESSION_ENC --from-file /run/ggpin-incoming/session.root
sudo shred -u /run/ggpin-incoming/session.blob /run/ggpin-incoming/session.root && sudo rmdir /run/ggpin-incoming
```

Telefon, kod va 2FA paroli — yashirin so‘rovlarda. `BANK_FEED_MODE=live` ga o‘tish va birinchi start — runbook 1a va README-2 14-qadam 4–6.

## 4. Almashtirish (rotation)

Umumiy: almashtirishdan keyin `preflight.sh --expect-running` (`fail=0`) va 5-bo‘limdagi zaxira to‘plami yangilanadi. Sabab va vaqt AuditLog’ga
emas, ega jurnaliga yoziladi (kim, qachon, nega).

**4.0 Kalit faylini ataylab almashtirish** (1-buyruq mavjud faylga tegmaydi). Faqat (a) 4.1–4.3 tartibi ichida yoki (b) shu kalit bilan hali hech
narsa shifrlanmagan placeholder uchun (1-bo‘lim). Tonapi kaliti uchun 4.0 **ishlatilmaydi** — faqat SECRETS-TONAPI.md 3. `<uid>` — 1-bo‘lim jadvalidan:
`openssl rand -base64 32 | sudo install -m 0400 -o <uid> -g <uid> /dev/stdin /etc/ggpin/secrets/<fayl>` (ustidan yozadi). **Diqqat:**
`wallet_enc_key` dan keyin `TON_MNEMONIC_ENC` 3.1 (`ton:encrypt-mnemonic`) bilan qayta shifrlanmasa **worker boot qilmaydi** (4.1 (3)).

**4.1 `wallet_enc_key` / `TON_MNEMONIC_ENC`.** Hamyon iborasining o‘zi sizgan deb gumon qilinsa — bu kalit almashtirish emas, **hamyon
almashtirish** (D-71 (4)): yangi hamyon, pul unga, Fragment qayta ulanadi, keyin quyidagi tartib. Faqat kalit yangilanadi:
(1) `$C stop worker` — `fulfill-order` job’lari Redis’da kutadi; (2) 4.0 bilan yangi `wallet_enc_key` (`<uid>` 10003); (3) 3.1 — qog‘ozdagi
ibora bilan qayta shifrlash; (4) `$C up -d --force-recreate --no-deps worker`; worker boot’da blob va kalit mosligini tekshiradi. (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)

**4.2 `fragment_session_enc_key`.** (1) `$C stop worker`; (2) 4.0 bilan yangi kalit (10003); (3) 3.2 — sessiyani qayta import (eski blob yangi kalit bilan
o‘qilmaydi); (4) `$C up -d --force-recreate --no-deps worker`. (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)

**4.3 `bank_feed_enc_key` / `BANK_FEED_SESSION_ENC`.** Faqat yangi login bilan birga: (1) `bankfeed.env` da `BANK_FEED_MODE=off`,
`$C up -d --force-recreate --no-deps bankfeed`; (2) Telegram → Devices: eski sessiyani yopish; (3) 4.0 bilan yangi kalit (10004); (4) 3.3; (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
(5) `BANK_FEED_MODE=live`, qayta yaratish; `newAuthorization` + pauza kutiladi → runbook 3a → `card:resume --confirm-security-pause`.

**4.4 Postgres paroli (`ggpin_api` va boshqalar).** README-3 2-qadamdagi bitta rol uchun: yangi parol fayli → `\password` (pipe) →
`--db-url` → shu servisni darhol qayta yaratish (`migrate` uchun — keyingi migratsiyadan oldin). Ochiq ulanishlar eski parol bilan
ham ishlayveradi, yangilari yangi parolni talab qiladi: oraliq bir necha soniya.

**4.5 Redis paroli / ACL.** Yangi parol fayli → ACL faylidagi shu foydalanuvchi xeshi → `--redis-url` → `$C restart redis` va darhol
`$C up -d --force-recreate --no-deps api worker bankfeed` (Redis’da `ACL LOAD` huquqi hech kimda yo‘q: qisqa uzilish, AOF navbatlarni saqlaydi). (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
Tartib va qaytarish: README-3 B va C. Parol o‘zgarmay faqat kalit naqshi qo‘shilsa — README-3 B-1.

**4.6 api sirlari** (2-jadval): `$E ... --random-b64url` → `$C up -d --force-recreate --no-deps api`. Bir vaqtda hammasini emas, bittalab.

**Qachon:** qurilma yo‘qolganda yoki sherik chiqqanda (README-2 13-qadam 6-band), sir sizgan deb gumon bo‘lganda, xodim o‘zgarganda. Rejali davriy almashtirish shart emas (Q7: KMS keyinroq).
**Sherik chiqqanda — shartsiz** (SA, D-71 (4)): 4.1 hamyon almashtirish (yangi ibora, pul yangi hamyonga), yangi passphrase, yangi 5-to‘plam,
keyin 4.2–4.6 va tonapi kaliti (SECRETS-TONAPI.md 4). USB va qog‘ozni qaytarib olish **yetmaydi**: u ibora yoki to‘plam nusxasini olgan bo‘lishi mumkin, eski to‘plam esa eski
passphrase bilan ochiladi (5). To‘plamda `/etc/ggpin` ning **hammasi** bor, shuning uchun 4.1–4.6 dan tashqari ham (SA S5E-10):

- **4.3 istisnosi:** odatdagi «ikkala sherik yonida» talabi o‘rniga ega (va guvoh) bajaradi; eski bank-feed sessiyasi Telegram → Devices →
  **Terminate all other sessions** bilan yopiladi — to‘plamdagi `BANK_FEED_SESSION_ENC` + `bank_feed_enc_key` = to‘liq Telegram sessiyasi.
- **Backup (B2 + restic):** B2 konsolida VPS kaliti va bucket’ning boshqa kalitlari o‘chiriladi, yangi kalit → `backup_s3_credentials`.
  `restic_password` ni almashtirish **yetmaydi** (master kalit o‘zgarmaydi): yangi repozitoriy (`init --from-repo` va `copy`) — aynan B2.md 5-bo‘lim.
- **`backup_pgpass`** (`ggpin_backup` roli paroli): `deploy/backup/RESTORE.md` dagi tartib bilan yangi parol, keyin `$C up -d backup`.
- **Sovg‘a kartasi kalitlari** (D-115, ulangan bo‘lsa): `voucher_enc_key` ga yangi versiya (SECRETS-VOUCHER.md 3); eski kodlar ochilgan hisoblanadi. `voucher_hash_key` almashmaydi.
- **ops bot:** BotFather → ops bot → `/revoke`, yangi token → `ops_bot_token` (10006), `$C up -d --force-recreate --no-deps monitor`.
- **Dead-man URL’lari:** Healthchecks.io’da ikkala check uchun yangi ping URL (eskisini o‘chirish) → `deadman_host_url` (10006),
  `deadman_backup_url` (70); monitor va backup qayta yaratiladi. Eski URL bilan begona «tirik» signal yubora olmasin.
- **`redis_ops_password`** — 4.5 (`ops` xeshi ACL’da ham yangilanadi); **`postgres_password`** ham yangilanadi (4.0 kabi — `openssl rand -hex 32`, uid 70; 1-buyruq mavjud faylga tegmaydi — + superuser `\password`).
- **Hisoblar (SA S5F-8):** bank-feed Telegram akkauntida 2FA paroli yangilanadi, Settings → Privacy → Active websites’da Fragment uzib
  qo‘yiladi (keyin 3.2); GitHub (ghcr push) va VPS’dagi pull tokeni, B2, Healthchecks.io, BotFather egasi, domen registratori — sherik
  kirgan har biri: parol + 2FA yangilanadi, uning a’zoligi/tokeni o‘chiriladi. Ikkinchi TON hamyoni (D-71) ham 4.1 kabi almashtiriladi;
  bank bot ID’lari Telegram’da qayta tekshirilib, pin qayta yoziladi (README-3 B-5).
- **Admin panel:** `AdminUser` deactivate, `ADMIN_TELEGRAM_IDS` dan olish (`$E ... --tty`, api qayta yaratiladi), admin sessiyalarini bekor qilish.
- **Xost:** WireGuard’dan uning peer’i olinadi (`wg set wg0 peer <kalit> remove` + `wg0.conf`), `deluser --remove-home <login>`, `sshd_config` dagi
  `AllowUsers` va har `authorized_keys` dan u o‘chiriladi; sherikda root bo‘lgani uchun yashirin qoldiq (cron, systemd unit, SSH kalit,
  docker image) tekshiriladi; ishonch bo‘lmasa — VPS yangidan quriladi (README 1-qadamdan) va to‘plamdan tiklanadi.
- Hammasidan keyin: `preflight.sh --expect-running` → `fail=0`, yangi 5-to‘plam va tiklash mashqi.

## 5. Oflayn zaxira

- **Hamyon:** haqiqiy zaxira — qog‘ozdagi 24 so‘z, ikkala sherikda (D-71). `wallet_enc_key` + `TON_MNEMONIC_ENC` juftligi ibora bilan
  teng kuchli: ularni bitta to‘plamda saqlash hamyonni saqlashga teng — shuning uchun to‘plam kuchli parol bilan shifrlanadi.
- **To‘plam** (VPS o‘lsa tez tiklash, RTO ≤ 2 soat): `/etc/ggpin` (env fayllar, `secrets/`, `redis_ops_password`) gpg bilan simmetrik
  shifrlanadi (gpg Ubuntu’da bor). Parol (passphrase) — kamida 6 tasodifiy so‘z, TTY’da so‘raladi. `--no-symkey-cache` — gpg-agent parolni
  keshda ushlab qolmaydi; S2K SHA512 + eng katta takror soni — parolni sinab ko‘rish sekin. To‘plam faqat **RAM’da** (`/run`, tmpfs) va
  `umask 077` bilan yoziladi (SA L-H); vaqt — `preflight.sh --expect-running` `fail=0` va worker boot muvaffaqiyatli bo‘lgandan **keyin**.
  Nomi neytral (`b-<sana>.bin`, SA S5D-9): USB topilsa ham nima ekani ko‘rinmaydi. **Manifest invarianti:** `/etc/ggpin` dagi har fayl yo
  sirsiz, yo faqat ≥128 bit tasodifiy sirlarni saqlaydi (`openssl rand`, issued tokenlar) — shunda uning sha256’i sirni ochmaydi. Inson
  tanlagan parolli fayl bo‘lmasligi kerak; bo‘lsa, u manifestdan `! -name <fayl>` bilan chiqariladi (to‘plamda qoladi).

```bash
sudo install -d -m 0700 -o root -g root /run/ggpin-bundle
D=$(date -u +%F); F=/run/ggpin-bundle/b-$D.bin; M=/run/ggpin-bundle/b-$D.sha256
G="sudo gpg --no-symkey-cache --pinentry-mode loopback"
sudo -v                                   # D-10: sudo paroli avval; keyin TTY’da faqat gpg passphrase so‘raladi
sudo sh -c 'umask 077; cd /etc && find ggpin -type f -exec sha256sum {} + | sort -k2' | sudo install -m 0400 /dev/stdin $M   # manifest (sir emas)
sudo sh -c 'umask 077; tar -C /etc -cz ggpin | gpg --no-symkey-cache --pinentry-mode loopback --symmetric --cipher-algo AES256 \
  --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 -o "$1" && chmod 0400 "$1"' sh $F      # umask 077: fayl 0600 bo‘lib tug‘iladi
$G -d $F | sudo tar -tz | sort                                             # nomlar ro‘yxati: tez tekshiruv (SA I-1)
```

- **USB’ga olish** (to‘plam 0400 root: `scp` uni o‘qiy olmaydi). VPS’da, `/run/user/<uid>` — kirgan foydalanuvchining tmpfs’i; oxirgi SSH
  sessiyasi yopilganda logind uni o‘chiradi, shuning uchun **`scp` tugaguncha sessiyani yopmang**:

```bash
O=$(id -u); R=/run/user/$O
if [ "$(findmnt -no FSTYPE "$R")" = tmpfs ] && [ "$(loginctl show-user "$O" -p Linger --value)" = no ]; then   # SA S5D-6
  sudo install -m 0400 -o "$O" -g "$(id -g)" "$F" "$M" "$R/"
  sudo sha256sum "$F"                     # xeshni yozib oling (sir emas) — USB’dagi nusxalar shu bilan solishtiriladi
else
  echo "STOP: $R tmpfs emas yoki Linger=yes (fayl sessiyadan keyin qoladi) — nusxa olinmadi"           # SA S5E-11
fi
```

Ega kompyuterida PowerShell (WireGuard ulangan; `E:` — ega USB’si, `F:` — sherik USB’si), to‘g‘ridan-to‘g‘ri USB’ga. `ssh -t … sudo cat`
bilan olish **taqiqlanadi**: pty `\n` ni `\r\n` ga aylantiradi va shifrlangan to‘plam buziladi. PowerShell’da `<...>` yozib bo‘lmaydi
(`<` — parse xatosi), shuning uchun sana va uid avval o‘zgaruvchiga beriladi:

```powershell
$d = '2026-12-01'; $u = 1001    # to'plam sanasi va VPS'dagi `id -u`
scp "deploy@10.66.0.1:/run/user/$u/b-$d.*" E:\
Copy-Item "E:\b-$d.*" F:\
Get-FileHash -Algorithm SHA256 "E:\b-$d.bin", "F:\b-$d.bin"    # ikkalasi = VPS'da yozib olingan xesh
```

Nusxa **hech qachon** OneDrive papkasiga (Desktop/Documents sinxronlangan bo‘lishi mumkin) tushmaydi (SA S5D-7). Tushib qolsa: faylni
o‘chirish, Windows Recycle Bin, onedrive.live.com savatchasi (ikkinchi bosqich ham) va fayl versiyalaridan o‘chirish, voqeani ega jurnaliga
yozish. Xeshlar mos kelgach VPS’da: `shred -fu "$R"/b-* && sudo sh -c 'shred -fu /run/ggpin-bundle/* && rmdir /run/ggpin-bundle'`
(glob root shell’ida ochiladi: 0700 papkada oddiy shell’dagi `*` mos kelmaydi; qolsa `preflight.sh` FAIL beradi). Windows’da USB’dan
tashqari nusxa qolgan bo‘lsa (u shifrlangan, lekin eski passphrase bilan ochiladi — 5-bo‘lim oxiri), uni qoldirmaslik (SA S5E-12):
**Shift+Delete** bilan o‘chirish (oddiy Delete faylni Recycle Bin’ga ko‘chiradi xolos); Recycle Bin’da `b-*` yo‘qligini tekshirish;
Sozlamalar → Tizim → Saqlash → Zaxira (File History / «Windows Backup») yoqilgan bo‘lsa — o‘sha papka zaxirada ham bor: File History’da
faylni topib versiyalarini o‘chirish (yoki zaxira diskidagi `FileHistory` papkasidan); fayl xususiyatlari → **Previous Versions** (VSS,
tizim tiklash nuqtalari) ro‘yxatida nusxa bo‘lsa — `vssadmin list shadows` / tiklash nuqtalarini o‘chirish; voqeani ega jurnaliga yozish.

- **Passphrase:** qog‘ozda **ikki nusxa** — ega va sherikda bittadan, har biri o‘z USB’sidan **alohida** joyda (USB va parol birga topilmasin);
  raqamli nusxa (telefon, bulut, parol menejeri sinxroni) yo‘q.
- **Tiklash mashqi** (launch’dan oldin va **har almashtirishdan keyin**; VPS emas). Drill xosti — faqat **fizik** mashina, Ubuntu live USB’dan
  «Try Ubuntu» rejimida, persistence’siz, kabel uzilgan va Wi-Fi o‘chiq. WSL, Hyper-V, VirtualBox va begona kompyuter **taqiqlanadi** (RAM
  Windows pagefile yoki hibernatsiya fayliga tushishi mumkin, SA D-1). ISO yozishdan oldin tekshiriladi (SA S5D-8): `SHA256SUMS` va
  `SHA256SUMS.gpg` releases.ubuntu.com dan, `gpg --verify SHA256SUMS.gpg SHA256SUMS` — imzo kaliti fingerprint’i ubuntu.com «How to verify
  your Ubuntu download» sahifasidagi bilan bir xil, keyin `sha256sum -c SHA256SUMS --ignore-missing` → `OK`. Mashqdan keyin mashina
  **o‘chiriladi** (RAM tozalanadi). Mashqda **worker, bankfeed va boshqa ilova konteyneri ishga tushirilmaydi**: kalitlar faqat tmpfs’da
  ochiladi va solishtiriladi. To‘plamli USB **faqat o‘qish** uchun ulanadi; har qadam xatoda to‘xtaydi (`bash -euo pipefail`):

```bash
lsblk -o NAME,SIZE,LABEL,MOUNTPOINTS                                      # USB bo'limini toping (masalan sdb1)
DEV=/dev/sdb1; S=b-2026-12-01                                             # lsblk dagi bo'lim va to'plam nomi (sanasi): avval shu ikkisi
sudo umount "$DEV" 2>/dev/null; sudo install -d /media/b && sudo mount -o ro,nodev,nosuid,noexec "$DEV" /media/b
if sudo env S="$S" bash -euo pipefail -s <<'DRILL'; then echo "MASHQ OK: jurnalga yozing"; else echo "STOP: mashq to'xtadi — jurnalga yozing"; fi
swapoff -a; test -z "$(swapon --show --noheadings)"                      # swap o‘chiq: ochilgan sir diskka tushmaydi
install -d -m 0700 /mnt/ggpin-drill
mount -t tmpfs -o size=16m,mode=0700,nodev,nosuid,noexec tmpfs /mnt/ggpin-drill
umask 077; cd /mnt/ggpin-drill
gpg --no-symkey-cache --pinentry-mode loopback -d "/media/b/$S.bin" | tar -xz
sha256sum -c --quiet "/media/b/$S.sha256" && echo MANIFEST-OK           # faqat nosoz qatorlar + MANIFEST-OK
cd /; umount /mnt/ggpin-drill; rmdir /mnt/ggpin-drill                   # tmpfs bilan birga hammasi RAM’dan yo‘qoladi
DRILL
```

Solishtiriladigan narsalar — faqat **sir bo‘lmagan** qiymatlar: manifestdagi sha256 (VPS’da to‘plam paytida olingan) va fayllar ro‘yxati;
sirning o‘zi ekranga chiqmaydi, `cat`/`grep` qilinmaydi. **Hamyon blob ↔ `wallet_enc_key` ↔ `TON_WALLET_ADDRESS` mosligi mashqda
isbotlanmaydi** — u VPS’dagi worker boot tekshiruvi bilan isbotlanadi (mos kelmasa boot rad etiladi): to‘plam shu boot muvaffaqiyatidan keyin
olingani va `sha256sum -c` baytlar bir xilligini ko‘rsatgani uchun, tiklangan nusxa o‘sha ishlagan to‘plamning o‘zi. Kalitlarni oflayn
ochib tekshiradigan CLI (`--network none --read-only`, DB/Redis’siz) hozir **yo‘q** — mavjud CLI’lar (`ton:selftest`, import CLI’lar) DB,
Redis yoki TTY login talab qiladi; backlog: `keys:verify`. Natija (sana, `MANIFEST-OK`, kim) ega jurnaliga yoziladi; eski to‘plam USB’dan
yangisi shu mashqdan o‘tgandan **keyin** o‘chiriladi. **Eski to‘plam o‘chirilgandan keyin ham tiklanishi mumkin** (flash xotira bloklarni
o‘zi ko‘chiradi, `shred` ham kafolat bermaydi) va **eski passphrase bilan ochiladi**: ichida eski `wallet_enc_key` + eski `TON_MNEMONIC_ENC` =
o‘sha hamyon (D-12). Uni faqat **hamyon almashtirish** (4.1, D-71 (4)) bekor qiladi — kalit almashtirish emas. Ma’lumotlar bazasini tiklash
mashqi — alohida, `deploy/backup/RESTORE.md` «Restore drill» (u ham worker’siz, hamyon kalitisiz).

- Backup kaliti (P11-S9) o‘z hujjatida: `deploy/backup/RESTORE.md`.

## 6. Tekshiruv (S5 dalili)

```bash
sudo sh -c "stat -c '%n %a %u:%g' /etc/ggpin /etc/ggpin/*.env /etc/ggpin/secrets/* /etc/ggpin/redis_ops_password"   # glob root shell’ida
sudo bash /opt/ggpin/vps/preflight.sh --expect-running | tee preflight-s5-$(date -u +%F).txt      # SUMMARY fail=0
sudo journalctl --since -1d | grep -c -E 'TON_MNEMONIC_ENC=|BANK_FEED_SESSION_ENC=|postgresql://[^:]+:[^@<]+@|redis://[^:]+:[^@<]+@|[0-9]{8,10}:[A-Za-z0-9_-]{35}|stel_'   # 0
$C logs --no-color --since 24h | grep -c -E 'postgresql://[^:]+:[^@<]+@|redis://[^:]+:[^@<]+@|stel_|[0-9]{8,10}:[A-Za-z0-9_-]{35}'      # 0
```

journald naqshi bot token shaklini (`<8–10 raqam>:<35 belgi>`, SA I-3) va Fragment cookie nomlarini (`stel_`) ham ushlaydi; `TON_MNEMONIC_ENC=` (qiymat bilan): `sudo` ning `COMMAND=` qatorlarida faqat nom (`env-set.sh ... TON_MNEMONIC_ENC --from-env-line`)
bo‘ladi va u soxta signal bermaydi. `preflight` api konteynerida worker sirlarining **nomi** ham yo‘qligini, worker/bankfeed’da api sirlari
yo‘qligini, web/admin/proxy’da hech qanday backend siri yo‘qligini (`docker inspect` dan faqat nomlar), qolib ketgan `ggpin-keytool` konteyneri
yo‘qligini va har env fayldagi DB/Redis foydalanuvchisi o‘z servisiniki ekanini tekshiradi.
