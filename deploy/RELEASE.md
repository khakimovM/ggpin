# Release, deploy va rollback (P11-S14)

Image’lar faqat CI’da yig‘iladi va yopiq registry’ga digest bilan qo‘yiladi (D-73 (5)). VPS’da manba ham, kompilyator ham
yo‘q. Bitta release = bitta commit’ning oltita ilova image’i (D-76 (6)) va yettinchisi — `backup` (`deploy/backup/Dockerfile`).
`backup` manifestda `BACKUP_IMAGE=` qatori bilan keladi; deploy uni pull qilib tekshiradi, lekin **almashtirmaydi** — backup konteyneri
qo‘lda, backup oynasidan tashqarida o‘tkaziladi: [vps/README-5.md](vps/README-5.md). Bu qatorsiz eski manifestlar ham qabul qilinadi
(rollback ularga ham ishlaydi). Staging `backup` image’ni faqat yig‘adi va production’ga uzatadi: staging’da backup servisi yo‘q,
staging deploy uni pull ham qilmaydi — demak backup image staging’da **ishlab sinalmaydi**; uning sinovi README-5 dagi read-back.
Prod amalda egasining lokal `ggpin-deploy/2-deploy.sh` skripti (git’da emas) bilan deploy qilinadi: u `backup_image_check` ni chaqirmaydi,
shuning uchun README-5 1-bo‘limi NEW’ni o‘zi pull qilib tekshiradi.

| Fayl                                | Vazifasi                                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `.github/workflows/release.yml`     | qo‘lda ishga tushadi (`main`; `staging`, keyin `production`), manifestni chiqaradi va artifact qiladi |
| `.github/scripts/release-images.sh` | staging: yettitasini yangidan yig‘adi; production: staging digest’larini oladi, faqat `web`/`admin`   |
| `deploy/deploy.sh`                  | manifest bo‘yicha deploy                                                                              |
| `deploy/rollback.sh`                | oxirgi tugagan yoki oldingi release’ga qaytish (faqat kod)                                            |
| `deploy/release-lib.sh`             | umumiy funksiyalar; `release-state.sh` — ishlayotgan holat, `pending.env`, preflight, almashtirish    |
| `deploy/release-smoke.sh` va boshq. | smoke; `release-staging.sh` — staging himoyasi; `rollback-schema.sh` — rollback sxema tekshiruvi      |

## 1. Bir martalik sozlash (ega)

1. **Registry: GHCR** (tavsiya, ega tasdiqlaydi). CI o‘zining `GITHUB_TOKEN` i bilan push qiladi (`packages: write`), repo’da registry
   siri saqlanmaydi. Private repo’ning paketlari private bo‘ladi.
2. **GitHub Environments:** `staging` va `production` (Settings → Environments). `production` ga **Required reviewers = ega**.
3. **Environment variables** (secret emas, hammasi brauzerga chiqadi), har environment’da o‘z qiymati:
   `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_BOT_USERNAME`, `VITE_API_URL` (majburiy);
   `NEXT_PUBLIC_SUPPORT_URL`, `NEXT_PUBLIC_TELEGRAM_CHANNEL_URL`, `NEXT_PUBLIC_ANALYTICS_SITE_ID`, `VITE_ENV_LABEL` (ixtiyoriy).
   Production: `VITE_API_URL=https://admin.ggpin.uz/api/v1`, `VITE_ENV_LABEL=PRODUCTION`.
4. **VPS’da registry’dan o‘qish:** GitHub’da faqat `read:packages` huquqli token (classic PAT), VPS’da bir marta TTY orqali:
   `sudo docker login ghcr.io -u <github-login>` (parol so‘raganda tokenni kiriting; buyruq qatoriga yozmang).
5. **Branch protection:** `main` uchun `verify`, `roles`, `e2e-web`, `e2e-webkit`, `gitleaks`, `audit` majburiy tekshiruvlar.
   Release workflow ham shu oltita job’ning **eng so‘nggi** natijasi (`ci.yml`, `security.yml`, shu commit, `main`) yashil
   bo‘lmasa to‘xtaydi.
6. **`compose.env`** (`deploy/env/compose.env.example`): `GGPIN_ENV_DIR=/etc/<project>`, `GGPIN_SECRETS_DIR=/etc/<project>/secrets`
   (aynan shu; boshqa qiymat bo‘lsa deploy rad etadi — staging prod fayllarini hech qachon ulamaydi) va
   `GGPIN_REGISTRY_PREFIX=ghcr.io/<owner>` (manifestdagi har image `<prefix>/ggpin-<servis>@sha256:…` bo‘lishi shart).
7. **Staging** (`/etc/ggpin-staging`): o‘z boti (boshqa bot id va `TELEGRAM_BOT_USERNAME`), `FULFILLMENT_DRY_RUN=true`,
   `TON_NETWORK=testnet` (yoki bo‘sh `TON_MNEMONIC_ENC`), o‘z sir fayllari, `BANK_FEED_MODE=off` (yoki BANK_FEED sirlarisiz).
   `deploy.sh` va `rollback.sh` buni har staging ishidan oldin tekshiradi. Compose’ning o‘zi ko‘rsatgan config
   (`--profile '*' config --format json`: `migrate` va `restore` one-off’lari ham, env_file’lar ichida) staging va prod
   uchun olinadi va faqat pipe orqali tarmoqsiz, cheklangan (60 s, 128 MB, 32 pid, no-new-privileges) bir martalik
   konteynerga (release’ning api image’i) beriladi: sirli kalitlar va URL ichidagi login/parol SHA-256 bilan solishtiriladi.
   URL paroli login’dan alohida ham solishtiriladi. Hostda prod `compose.env` umuman yo‘q bo‘lsa — WARN (solishtirish
   o‘tkazib yuboriladi, qolgan tekshiruvlar ishlaydi); u **bor-u render bo‘lmasa — FAIL** (ochish flag’i yo‘q). Staging
   render’ida `migrate` servisi bo‘lmasa — FAIL: `--profile '*'` ni bilmaydigan eski compose. **Docker Compose talabi:**
   `--profile '*'` hamma profilni render qilishi shart; tasdiqlangani v5.1.4 (lokal mashq), VPS’da
   `docker compose version` shundan past bo‘lmasin. Bind mount faqat `/opt/ggpin/{proxy,postgres,redis,monitor}/`,
   `/etc/ggpin-staging/`, `/var/lib/ggpin-staging/` dan; yo‘lning istalgan joyida `.` yoki `..` segmenti — rad. Nomli
   volume faqat `ggpin-staging_…` nomli va `driver_opts` siz. `/etc/ggpin/` yoki `/var/lib/ggpin/` dan env_file/secret,
   `external` volume/network/secret bo‘lsa — rad. Sir fayllari trim qilingan holda `cmp` bilan solishtiriladi.
   `/etc/ggpin-staging` va `/var/lib/ggpin-staging` ichida symlink, ikkinchi hard link yoki tashqariga olib chiqadigan yo‘l
   bo‘lsa — rad. Qiymatlar diskka ham, log’ga ham tushmaydi.
8. **`COMPOSE_FILE`** faqat `/opt/ggpin/compose.prod.yml`, `backup/compose.backup.yml`, `monitor/compose.monitor.yml` bo‘lishi mumkin
   (staging’da faqat `compose.prod.yml`). `compose.env` qatorlari faqat `KEY=qiymat`, `# izoh` yoki bo‘sh: `export KEY=`,
   boshidagi bo‘shliq yoki `KEY = v` — rad (qator raqami chiqadi, qiymat emas).
   Compose har doim bo‘sh muhitda (`env -i`: qat’iy `PATH=/usr/sbin:/usr/bin:/sbin:/bin`, `HOME=/root`,
   `DOCKER_CONFIG=/root/.docker` va tekshirilgan ikki katalog) ishga tushadi, shuning uchun shell’dagi `*_IMAGE`, `COMPOSE_*`,
   `DOCKER_*` va `sudo -E` bilan kelgan `HOME` (undagi `.docker/cli-plugins`) hech narsani o‘zgartirmaydi. `/root/.docker`
   egasi root va ruxsati `0700` bo‘lmasa, deploy va rollback FAIL beradi (`sudo chmod 0700 /root/.docker`).

### Pinning

Barcha workflow’lardagi action’lar **commit SHA** bilan yozilgan (2026-11-30): `actions/checkout` v4.4.0 (`11d5960a…`),
`actions/setup-node` v4.4.0 (`49933ea5…`), `actions/upload-artifact` v4.6.2 (`ea165f8d…`), `actions/cache` v4.3.0 (`0057852b…`),
`gitleaks/gitleaks-action` v2.3.9 (`ff98106e…`). Versiyani yangilashda SHA’ni shunday oling:

```bash
gh api repos/actions/checkout/git/ref/tags/<versiya> --jq .object      # type=tag bo‘lsa: gh api repos/actions/checkout/git/tags/<sha> --jq .object.sha
```

## 2. Release (staging → production promotion)

1. Actions → **Release** → Run workflow → `main`, `staging`. Bu run yettita image’ni (`backup` bilan) yangidan yig‘adi (teg `<sha>-staging-<run>`,
   hech qachon qayta ishlatilmaydi) va manifestni Summary’ga hamda `release-manifest-staging` artifact’iga yozadi.
2. VPS’da (Summary’dagi buyruq): `sudo install -m 0600 -o root -g root /dev/stdin /etc/ggpin-staging/releases-incoming.env`
   (manifestni joylang, Ctrl-D), keyin
   `sudo bash /opt/ggpin/deploy.sh --project ggpin-staging --manifest /etc/ggpin-staging/releases-incoming.env`.
3. Staging yashil bo‘lsa — **Release** → `production`, `staging_run_id` = 1-qadamdagi run raqami (ega tasdiqlaydi). Workflow o‘sha
   run `release.yml`, shu commit, `main` va `success` ekanini tekshiradi, uning artifact’idan `api`/`worker`/`migrate`/`proxy`/`backup`
   digest’larini oladi (teg bo‘yicha emas; har biri digest bilan pull qilinib revision label tekshiriladi) va faqat `web`/`admin` ni
   production URL’lari bilan yig‘adi. Shu tarzda staging’da sinalgan aynan o‘sha baytlar production’ga boradi — `web`/`admin`
   bundan mustasno: ular production URL’lari bilan qayta yig‘iladi va staging’da sinalmaydi.
4. VPS’da: `/etc/ggpin/releases-incoming.env` (xuddi shunday, 0600 root), keyin
   `sudo bash /opt/ggpin/deploy.sh --project ggpin --manifest /etc/ggpin/releases-incoming.env`.

Manifest — sir emas (image nomlari va digestlar). Unda boshqa qator, boshqa registry/repo, digestsiz image yoki boshqa muhit
bo‘lsa deploy rad etadi.

## 3. `deploy.sh` tartibi

**`deploy.sh` va `rollback.sh` ni faqat `tmux` yoki `screen` ichida yurgizing** (`tmux new -s deploy`): ssh uzilsa skript
HUP olib yarmida to‘xtamasligi uchun. Ayniqsa 6-qadam (migrate) uzilmasligi kerak: u yerda signal kelsa, skript §5 xabarini
chiqaradi — `_prisma_migrations` ni tekshirmaguncha hech narsa qilmang.

1. manifestning shaxsiy nusxasi, keyin faqat nusxa tekshiriladi va ishlatiladi
2. digest bo‘yicha `pull`; har image’ning `org.opencontainers.image.revision` = release commit (web/admin: `uz.ggpin.release-env` ham).
   Manifestda `BACKUP_IMAGE` bo‘lsa (production), u ham pull qilinib shunday tekshiriladi, lekin `compose.env` ga yozilmaydi; `compose.env`
   dagi backup image boshqa mazmunda bo‘lsa (`uz.ggpin.source-tree` farq qiladi yoki yo‘q) — WARN, [vps/README-5.md](vps/README-5.md)
3. `pending.env` yoziladi (oldingisi `pending.prev` ga), keyin `compose.env` dagi oltita `*_IMAGE` qatori almashtiriladi, `config -q`, atomik
4. preflight: production — `vps/preflight.sh` (COMPOSE_FILE’dagi har fayl uchun `--compose`); staging — `release-staging.sh` (§1.7)
   `node deploy/vps/env-names-check.mjs` → `SUMMARY gaps=0` CI’ning `verify` job’ida har PR’da ishlaydi (SA L-4; ilova o‘qiydigan env nomi example/compose’da bo‘lmasa yoki preflight’ning WORKER_ONLY/API_ONLY ro‘yxati `env-secrets.ts` dan farq qilsa FAIL); reliz tag’idan oldin CI yashil ekanini tekshiring.
5. **deploydan oldingi backup** (`/opt/ggpin/backup/pre-deploy.sh --project <p> --reason "pre-deploy <sha>"`, P11-S9; yo‘q yoki xato
   bo‘lsa deploy to‘xtaydi)
6. `--profile migrate run --rm -T migrate` (`migrate deploy` + `grants.sql`); o‘tsa `pending.prev` o‘chiriladi
7. api → web + admin → proxy (har biri healthy)
8. **worker, keyin bankfeed oxirida** (SIGTERM; exit 143 yoki 0 — normal, 137 — WARN)
9. smoke: `/health/live` proxy orqali 200, `/health/ready` tashqaridan 404, ichkarida `db=ok redis=ok` (+ worker heartbeat),
   `getWebhookInfo`: URL bizniki va yangi API ko‘tarilgandan beri xato yo‘q
10. `current.env`/`previous.env` yoziladi, `pending.env` o‘chiriladi (`/var/lib/<project>/releases/`)

**Tartib istisnosi — qo‘lda deploy (D-108, birinchi BuyPin relizi).** Eganing lokal skripti (`2-deploy.sh`, repo’da emas) bu relizda
worker’ni **api’dan oldin** almashtiradi: migratsiya → `grants.sql` → `verify-roles` → **worker** → api → web, admin, proxy → bankfeed.
Shunda yangi api yozgan buyurtmani eski worker hech qachon olmaydi. Yangi worker sog‘lom bo‘lmasa, skript faqat uni eski image’ga
qaytaradi va to‘xtaydi. Sxema faqat qo‘shuvchi bo‘lgani uchun bu mumkin. Skript `deploy.sh` bilan bitta qulfni oladi va
`/var/lib/ggpin/releases` ga bir xil yozuv qoldiradi, shuning uchun muvaffaqiyatli relizdan keyin `rollback.sh` nishoni to‘g‘ri. Reliz tugamay to‘xtagan bo‘lsa (`pending.env` bor),
skript qayta yurgizilmaydi: avval `rollback.sh --project ggpin`. `deploy.sh` ning o‘z tartibi
(yuqoridagi 7–8-qadam) o‘zgarmagan.

Exit: `0` — tayyor, `2` — WARN bilan tayyor (o‘qing), `1` — xato.

**Expand/contract majburiy.** 6-qadamdan 8-qadam tugaguncha **eski worker va bankfeed yangi sxemada ishlaydi** (7-qadamda esa
yangi api ham, eski worker ham bir vaqtda). Shuning uchun har migratsiya eski kod bilan ham ishlashi kerak: faqat qo‘shish
(nullable yoki default’li ustun, yangi jadval/indeks); o‘chirish, nomini o‘zgartirish, tur o‘zgartirish — faqat keyingi
release’da, eski kod undan foydalanmay qo‘ygandan keyin.

### 3a. Qaysi qadamda yiqilsa — holat va harakat

| Yiqilgan qadam                                | `compose.env`         | `current` / `pending` | Konteynerlar                                                             | Harakat                                                                                                             |
| --------------------------------------------- | --------------------- | --------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 1–5 (manifest, pull, env, preflight, backup)  | qaytarilgan (oldingi) | eski / oldingi holati | o‘zgarmagan                                                              | sababni tuzating, deployni qayta yurgizing                                                                          |
| 3–6 da TERM/HUP/INT (ssh uzildi)              | qaytarilgan (oldingi) | eski / oldingi holati | o‘zgarmagan                                                              | deployni qayta yurgizing                                                                                            |
| 3–6 da `kill -9` / elektr                     | **yangi**             | eski / **yangi**      | o‘zgarmagan                                                              | `rollback.sh --project <p>`: hamma servis `current` da → **repair** (hech narsa qayta ishga tushmaydi)              |
| 6 — migratsiyalardan bir qismi qo‘llangan     | qaytarilgan (oldingi) | eski / oldingi holati | o‘zgarmagan; baza: qo‘llanganlari yangi, yiqilgani `finished_at IS NULL` | §5; eski kod qo‘shilgan qismlar bilan ishlaydi (expand/contract)                                                    |
| 6 — migratsiyalar o‘tdi, `grants.sql` yiqildi | qaytarilgan (oldingi) | eski / oldingi holati | o‘zgarmagan; sxema yangi, huquqlar qisman                                | `grants.sql` xatosini tuzating, deployni qayta yurgizing (grants idempotent)                                        |
| 7 — api/web/admin/proxy                       | **yangi**             | eski / **yangi**      | bir qismi yangi, worker/bankfeed eski                                    | `sudo bash /opt/ggpin/rollback.sh --project <p>` (nishon = `current.env`) yoki fix forward                          |
| 8 — worker/bankfeed                           | **yangi**             | eski / **yangi**      | api/web/admin/proxy yangi; worker yoki bankfeed eski yoki to‘xtagan      | xuddi shu rollback buyrug‘i                                                                                         |
| 9 — smoke                                     | **yangi**             | eski / **yangi**      | hammasi yangi                                                            | xuddi shu rollback buyrug‘i (yoki sababi tashqi bo‘lsa — tuzatib, deployni qayta)                                   |
| 7–9 da TERM/HUP/INT                           | **yangi**             | eski / **yangi**      | qisman yangi (FAIL xabari aytadi)                                        | xabardagi rollback buyrug‘i                                                                                         |
| 10 — yozuv (`current.env`) yiqildi            | **yangi**             | eski / **yangi**      | hammasi yangi                                                            | sababni tuzating, keyin xabardagi `rollback.sh --to <state>/pending.env` — repair, hech narsa qayta ishga tushmaydi |

«Oldingi holat»: B deployi 7–9-qadamda yiqilib, keyin C deployi 1–6-qadamda yiqilsa, `compose.env` ham, `pending.env` ham B ga
qaytadi, shuning uchun rollback yana `current` (A) ga boradi. Har FAIL xabari konteynerlarning haqiqiy holatini aytadi
(`running: <release> for api,web; <release> for worker`): bu compose.env’dan emas, konteynerlar ishlayotgan image’dan olinadi.
Rollback yarmida (4–6-qadam) yiqilgan bo‘lsa (`rollback.env` bor), keyingi deploy shu rollback nishonini «qaytish yo‘li» deb
biladi: u ham yiqilsa, rollback `current` ga emas, aynan shu nishonga boradi; deploy muvaffaqiyatli tugasa, `previous.env` shu
nishon bo‘ladi. `deploy.sh` 7–9-qadamda yiqilsa, aniq buyruqni o‘zi chiqaradi. Birinchi deploy (hali `current.env` yo‘q) yiqilsa — rollback yo‘q,
faqat fix forward.

## 4. Rollback

```bash
sudo bash /opt/ggpin/rollback.sh --project ggpin        # nishon: pastdagi tartib
sudo bash /opt/ggpin/rollback.sh --project ggpin --to <manifest>
```

Default nishon, tartib bilan: tugamagan rollback (`rollback.env`) — davom ettiriladi; tugamagan deploy (`pending.env`) —
`current.env`; aks holda `previous.env`. **Rollback’dan keyin `previous.env` siljimaydi**: O → P rollback’dan keyin O (endigina
qochilgan buzuq release) hech qachon default nishon bo‘lmaydi. History’dagi oxirgi amal rollback bo‘lsa, default rad etiladi —
nishonni `--to <manifest>` bilan aniq bering (avvalgi Release run’laridagi manifest). `previous.env` ni faqat deploy siljitadi.

Faqat kod. Migratsiya **hech qachon** orqaga qaytarilmaydi, `migrate` ishlamaydi. Nima ishlayotgani konteynerlardan o‘qiladi:

- hamma servis nishonda, healthy va yozib qo‘yilgan (`pending`/`rollback.env` yo‘q, `current` = nishon) — «nothing to roll
  back to», exit 1;
- hamma servis nishonda va healthy, lekin yozuv orqada (deploy 3–6 da `kill -9` bo‘ldi yoki rollback smoke’da yiqildi) —
  **repair**: yiqilgan migratsiya qatori yo‘q va `migrate` one-off ishlamayotgan bo‘lsa, `compose.env` nishonga, smoke, yozuv,
  markerlar tozalanadi; hech narsa qayta ishga tushmaydi;
- aks holda to‘liq rollback: avval `rollback.env` yoziladi, keyin `compose.env`, preflight va sxema tekshiruvi. Shu yerda rad
  yoki TERM/HUP/INT bo‘lsa, ikkalasi ham qaytariladi. Almashtirish boshlangandan keyin yiqilsa, **xuddi shu buyruqni qayta
  yurgizing** — u o‘sha nishonga davom etadi.

To‘liq rollback’da `compose.env` dan keyin deploy’ning 4-qadamidagi preflight o‘tadi (`--to` bilan ham). So‘ng bazadagi
`_prisma_migrations` nishon migrate image’idagi `prisma/migrations` bilan solishtiriladi (`prisma migrate status` bunday
holatni ko‘rmaydi — 2026-11-30 mashqi):

- yiqilgan migratsiya qatori (`finished_at IS NULL`, `rolled_back_at IS NULL`) bo‘lsa — **har doim** rad (§5);
- nishonda bazada qo‘llanmagan migratsiya bo‘lsa — rad (bu oldingi release emas);
- bazada nishon bilmaydigan migratsiyalar bo‘lsa — rad; ro‘yxat chiqadi. Har birining SQL’ini o‘qing va tekshiring:
  faqat **qo‘shuvchi** (expand/contract), va eski kod e’tiborsiz qoldiradigan **yangi holat, bayroq yoki enum qiymati yo‘q**
  (masalan, yangi kod yozgan yangi `status` qiymatini eski kod tushunmasa, rollback pulni noto‘g‘ri yo‘lga solishi mumkin).
  Shunda `--accept-newer-schema=<nom1>,<nom2>` bilan aynan shu nomlarni bering; ro‘yxat to‘liq mos kelmasa — rad.

Eski kod yangi sxema bilan ishlay olmasa — bu rollback emas, backup’dan tiklash (buzuvchi amal, faqat ega qarori, `deploy/backup/`).

## 5. Migratsiya xato bersa

`_prisma_migrations` da `finished_at IS NULL` qator — Prisma keyingi `migrate deploy` ni ham, `rollback.sh` ni ham to‘xtatadi.
PostgreSQL’da Prisma migratsiya faylini bitta ko‘p-buyruqli so‘rov qilib yuboradi va server uni bitta yashirin tranzaksiyada
bajaradi: yiqilgan fayl odatda hech narsa qoldirmaydi. Istisnolar: faylda o‘zining `BEGIN`/`COMMIT` i bo‘lsa (shu nuqtagacha
qolganlari saqlanadi) va `CREATE INDEX CONCURRENTLY` (tranzaksiya ichida ishlamaydi; bunday migratsiya yozilmaydi yoki alohida
qilinadi). Hozirgi migratsiyalarda ikkalasi ham yo‘q (plpgsql funksiyalaridagi `BEGIN` bundan mustasno). Avval sababni toping,
`migrate resolve` faqat tushungandan keyin. `migrate reset` — **hech qachon** (production va staging).

Eng ko‘p uchraydigan sabab — `55P03` (`lock_timeout`): tungi backup yoki uzun tranzaksiya jadvalni band qilgan. Fayl hech narsa
qoldirmagan bo‘ladi (yuqoridagi istisnolar bo‘lmasa; jadval va ustunlarni tekshiring), shunda `migrate` konteynerida
`prisma migrate resolve --rolled-back <migratsiya nomi>`, keyin deploy qayta. 02:30 (Toshkent) atrofida deploy qilinmaydi: backup vaqti.

## 6. Lokal mashq

`deploy.sh --rehearsal --project ggpin-rehearsal…`: digestsiz lokal image’lar (WARN), `pull` va `getWebhookInfo` yo‘q, proxy
sertifikati tekshirilmaydi. `ggpin`/`ggpin-staging` bilan ishlamaydi. Faqat shu rejimda `GGPIN_DEPLOY_DIR`, `GGPIN_ENV_DIR`,
`GGPIN_STATE_DIR`, `GGPIN_COMPOSE_FILE`, `GGPIN_BACKUP_CMD` va `GGPIN_PREFLIGHT` (preflight o‘rnidagi stub; bo‘lmasa preflight
o‘tkazib yuboriladi) ishlaydi. Production yoki staging’da ulardan biri o‘rnatilgan bo‘lsa — FAIL. Rehearsal’ning
biror yo‘li (default’lari ham) `/opt/ggpin`, `/etc/ggpin*` yoki `/var/lib/ggpin*` ichida bo‘lsa — FAIL.

## 7. Staging va Telegram porti

Telegram webhook faqat 443/80/88/8443 portlarga keladi; ACME sertifikati 80/443 ni talab qiladi. Launch’gacha prod stek ko‘tarilmagan
paytda staging 80/443 da o‘z boti bilan ishlaydi (Q16), launch’dan oldin o‘chiriladi. Ikkalasi bir vaqtda kerak bo‘lsa — ikkinchi IPv4
yoki DNS-01 (Caddy plagini = yangi bog‘liqlik) — ega qarori.

## 8. Relizga xos qo‘lda qadamlar

Har reliz uchun shu yerga yoziladi; bajarilgandan keyin ham o‘chirilmaydi (qaysi reliz nimani talab qilganini ko‘rish uchun).

### Admin panel ochiq internetda (2026-12-10, D-98)

Admin vhost endi WireGuard manzillarini tekshirmaydi: panel istalgan qurilmadan ochiladi, proxy faqat yo‘llarni cheklaydi
([proxy/README.md](proxy/README.md) §6). Preflight’da unbound tekshiruvi yo‘q (`preflight-dns.sh` olib tashlandi).

**Reliz sharti:** `fix/admin-public` faqat `fix/admin-login-alert` bilan **bitta relizda** (yoki undan keyin) chiqadi — panel
alertsiz va limitsiz bir kun ham ochiq turmaydi. Ikkalasi bir reliz SHA’sida bo‘lmasa, deploy qilinmaydi.

Relizdan **oldin**, bir marta:

1. Har admin akkauntida Telegram 2FA — [vps/README-4.md](vps/README-4.md) 16-qadam (yo‘q bo‘lsa — `admin:deactivate`, 2FA’gacha).
2. Kompyuterlardagi `hosts` faylidan `10.66.0.1 admin.ggpin.uz` qatori o‘chiriladi; telefonlardagi WireGuard profili kerak emas.

Deploydan **keyin** (smoke’dan so‘ng, VPN o‘chiq qurilmadan) — o‘tmasa panel ochiq qolmaydi, §4 (Rollback) tartibida qaytariladi:

1. Admin panelga kiring → egaga **admin login alerti** keladi (kim, vaqt, IP). Kelmasa — to‘xtang.
2. Login sahifasida bot kodini **5 marta xato** kiriting → o‘sha kod yaroqsiz bo‘ladi va egaga «kod tugadi» alerti keladi (yangi kod so‘rash mumkin). Lockout (30 daqiqada 10 xato) relizda sinalmaydi — o‘zingizni 30 daqiqaga panelsiz qoldirmang.
3. `curl -s -o /dev/null -w '%{http_code}\n' https://admin.ggpin.uz/api/v1/orders` → `404`; `.../healthz` → `404`.

2026-12-09 dagi unbound (WireGuard DNS) VPS’ga o‘rnatilgan bo‘lsa — olib tashlanadi (preflight qoldiqni WARN qiladi):

```bash
sudo systemctl disable --now unbound
sudo apt-get purge -y unbound && sudo rm -f /etc/unbound/unbound.conf.d/ggpin-wg.conf
sudo systemctl unmask unbound-resolvconf.service
sudo ufw delete allow in on wg0 to any port 53 proto udp
sudo ufw delete allow in on wg0 to any port 53 proto tcp
sudo ss -H -ltnup | grep -E ':53[[:space:]]'       # faqat 127.0.0.53 / 127.0.0.54 (systemd-resolved)
sudo ufw status | grep -E '^53' || echo "53 qoidasi yo‘q"
```

Telefon peer’lari (`10.66.0.4`, `10.66.0.5`) `wg0.conf` ga qo‘shilgan bo‘lsa — o‘chiriladi va `sudo systemctl restart wg-quick@wg0`.

### WireGuard DNS — telefondan admin (2026-12-09) — bekor qilingan

D-98 bilan bekor qilindi (yuqoridagi bo‘lim): unbound talab qilinmaydi, telefon manzillari Caddyfile’dan olindi.

### 9-bosqich: SKU qatʼiy narxi (D-87)

1. **Postgres huquqlari — `grants.sql`.** Migratsiya `20261208100000_p9_sku_fixed_price` va `ggpin_api` ga
   `Sku."fixedPriceTiyin"` UPDATE huquqi. `deploy.sh` 6-qadami (`migrate deploy` + `grants.sql`) ularni o‘zi qo‘llaydi; qo‘lda
   ishlatmang. 6-qadam yiqilsa — §3a jadvali (grants idempotent). Tekshiruv: `deploy/postgres/verify-roles/` (yangi qator
   `Sku|fixedPriceTiyin|ggpin_api|UPDATE`). Huquq bo‘lmasa admin PATCH’da qatʼiy narxni o‘zgartira olmaydi (500), boshqa hech narsa buzilmaydi.
2. **Redis ACL — `~fixed-price:below:*` (worker foydalanuvchisi).** Fulfillment worker’ning qatʼiy narx kuzatuvi shu kalitlarga
   yozadi. ACL yangilanmasa worker har cost run’ida `NOPERM` oladi, xato log’ga yoziladi va `fixedPriceBelowFloor` /
   `fixedPriceRestored` alertlari **egaga umuman bormaydi** (pul xavfi yo‘q: zararli paketni API baribir sotmaydi). Tartib —
   COMPOSE.md «Redis users»: avval deploy (api → worker → bankfeed), keyin ACL va `restart redis` (sokin vaqtda). O‘rnatilgan
   faylda parol xeshlari bor, shuning uchun shablondan qayta yasalmaydi — faqat worker qatoriga bitta token qo‘shiladi:

   ```bash
   f=/etc/ggpin/secrets/redis_users.acl
   sudo grep -q '~fixed-price:below:\*' "$f" && echo "allaqachon bor" || {
     sudo sed 's| ~adapter:health:\* | ~adapter:health:* ~fixed-price:below:* |' "$f" \
       | sudo install -m 0400 -o 999 -g 999 /dev/stdin "$f.new" \
       && [ "$(sudo grep -c '~fixed-price:below:\*' "$f.new")" = 1 ] && sudo mv "$f.new" "$f" \
       || { echo "STOP: token qo‘shilmadi"; sudo rm -f "$f.new"; }
   }
   C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"   # COMPOSE.md bilan bir xil
   $C restart redis
   sudo cat /etc/ggpin/redis_ops_password | $C exec -T redis redis-cli --user ops --askpass \
     ACL DRYRUN worker SET fixed-price:below:check 1      # OK bo‘lishi kerak
   ```

   Staging’da xuddi shunday, `-p ggpin-staging` va staging’ning o‘z `/etc/ggpin-staging/` fayllari bilan (§1.7). Shablon (`deploy/env/redis-users.acl.example`) va
   `npm run test:roles -w worker` allaqachon yangi tokenni o‘z ichiga oladi.

3. **TON tarmoq to‘lovi zaxirasi — eslatma.** Qatʼiy narxning zarar chegarasi bitta to‘lov uchun
   `FIXED_PRICE_TON_FEE_NANO` (`packages/shared/src/money-fixed-floor.ts`, 0,05 TON) ni qo‘shadi; u worker’ning
   `TON_FEE_RESERVE_NANO` standart qiymatiga teng (worker testi `fixed-price-fee.spec.ts` tekshiradi). Env’da
   `TON_FEE_RESERVE_NANO` oshirilsa, konstanta ham shuncha oshirilishi kerak (alohida reliz), aks holda chegara haqiqiy
   zaxiradan past qoladi.

### Taʼminotchi kodi narx qatorida (D-108 (1))

Migratsiya `20261215100000_cost_snapshot_supplier_sku` (faqat qo‘shish) va `ggpin_fulfillment` ga `Quote` ning ikki ustunini
(`id`, `costSnapshotId`) o‘qish huquqi. Tartib: **migratsiya → `grants.sql` → worker**; `deploy.sh` uni o‘zi saqlaydi (6-qadam —
migratsiya va grants, 8-qadam — worker), qo‘lda deployda ham shu tartib shart. Huquq bo‘lmasa: Stars va Premium buyurtmalari ishlayveradi
(worker TON buyurtmasida `Quote` ni o‘qimaydi), USDT (taʼminotchi) buyurtmasi esa yuklanmaydi va hech narsa yuborilmaydi. Migratsiya bo‘lmasa
yangi worker va API narx qatorlarini o‘qiy olmaydi. Tekshiruv: `deploy/postgres/verify-roles/` (`Quote|id` va `Quote|costSnapshotId`).

### Redis ACL: admin kirish himoyasi kalitlari (2026-12-17, K15 tuzatishi)

`api` Redis foydalanuvchisiga to‘rtta naqsh qo‘shildi: `adm:login-fail:*`, `adm:login-cleanup`, `adm:session-ip:*`, `adm:alert:*`. Ular
2026-12-10 dan beri yetishmagan, kod esa Redis xatosida ataylab ochiq qoladi: **10 ta xato koddan keyingi 30 daqiqalik admin qulfi
production’da ishlamagan** (bitta koddagi 5 urinish chegarasi Postgres’da ishlagan).

`adm:login-cleanup` ochilgach API muddati o‘tgan admin kirish qatorlarini o‘chira boshlaydi, shuning uchun shu relizda `ggpin_api` ga
`LoginRequest` jadvalida `DELETE` ham berildi (`grants.sql`, migratsiya yo‘q). **Redis restart’i grants’dan keyin**, aks holda Postgres logida
`permission denied` chiqadi va `preflight.sh --expect-running` FAIL beradi. Tartib — [vps/README-3.md](vps/README-3.md) B-1: reliz fayllari →
1–3-bloklar (ACL fayli, restartsiz) → deploy (`grants.sql`) → 4–5-bloklar (restart, tekshirish). Kutilgan `diff` — aynan to‘rtta
`> api ~adm:...` qatori; deploy oxiridagi preflight’da shu kalitlarning `ACL DRYRUN` FAIL’lari va bitta `ACL LOG` FAIL’i kutilgan (aniq ro‘yxat B-1 da), restart’dan keyin `fail=0`.

### Redis ACL: BuyPin holati admin panelda (`adapter:health:BUYPIN`)

Fulfillment worker BuyPin holatini (`OK`/`DEGRADED`/`DOWN`, sabab kodi va rejim; kalit yoki balans summasi emas) `adapter:health:BUYPIN`
ga har 60 s yozadi, TTL 180 s. Worker’da `~adapter:health:*` allaqachon bor; **api** foydalanuvchisiga faqat o‘qish tokeni
`%R~adapter:health:*` qo‘shildi (shablon `deploy/env/redis-users.acl.example`, `npm run test:roles -w worker`, `vps/preflight-live.sh` matritsasi).
Parollar o‘zgarmaydi, migratsiya va `grants.sql` o‘zgarishi yo‘q.

Tartib — [vps/README-3.md](vps/README-3.md) B-1 (o‘sha bloklar, o‘zgartirmasdan): reliz fayllari `/opt/ggpin` ga → **1–3-bloklar** (ACL fayli
joyida yoziladi, Redis restart qilinmaydi) → **deploy** → **4–5-bloklar** (sokin vaqtda restart, `preflight.sh --expect-running` → `fail=0`). Faylni
`sed`/`mv` bilan almashtirmang: konteynerga bitta fayl ulangan, yangi inode’da Redis restart’i yiqilishi mumkin.

- **1-blokdagi kutilgan `diff`** — aynan bitta qator: `> api %R~adapter:health:*`. Boshqa `>` yoki har qanday `<` qatori bo‘lsa — to‘xtang.
- **Deploy oxiridagi `--expect-running` da kutilgan FAIL’lar** (Redis hali eski huquqlarda): `ACL DRYRUN api GETRANGE adapter:health:BUYPIN 0 63`
  (allowed kutilgan) va, agar shu orada admin mahsulot sahifasini ochgan bo‘lsa, bitta `ACL LOG has … entries` — unda faqat `username=api` va
  `adapter:health:BUYPIN` bo‘lsin. Matritsaning qolgan yangi qatorlari (`D api SET/DEL`, `D bankfeed GET`, `A worker SET`) eski ACL’da ham
  o‘tadi. Boshqa foydalanuvchi, boshqa kalit yoki boshqa FAIL bo‘lsa — to‘xtang.
- **Restart’dan keyin** `fail=0`.

**Bloklarni o‘tkazib yuborish xavfsiz emas.** Yangi shablon `/opt/ggpin/env` ga tushib, o‘rnatilgan fayl eski qolsa, `preflight-access.sh` ikkisini
solishtiradi va deploy 4-qadamda (migratsiyadan oldin) to‘xtaydi. Pul xavfi yo‘q: restart’gacha api `NOPERM` oladi (log’da bitta ogohlantirish,
keyingi xatolarda jim), panelda BUYPIN holati `UNKNOWN` («Maʼlum emas») bo‘ladi va yoqish dialogi baribir ogohlantiradi; sotuvni router hal
qiladi, bu kalitni o‘qimaydi.

Staging’da xuddi shunday, `-p ggpin-staging` va `/etc/ggpin-staging/` fayllari bilan. Tekshiruv: admin panel → mahsulot → «Yetkazish
yo‘nalishlari» da BUYPIN holati: `BUYPIN_MODE=off` → «Ishlamayapti», `readonly` → «Sekinlashgan», `live` va hisob joyida → «Ishlayapti».
