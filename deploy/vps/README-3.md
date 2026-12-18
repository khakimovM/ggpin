# DB rollari va Redis foydalanuvchilari — bootstrap, yangilash, qaytarish (11-bosqich, S6-F)

> 2-qism: [README-2.md](README-2.md) (7–14-qadamlar). Sirlarning umumiy runbook’i: [SECRETS.md](SECRETS.md). Kim bajaradi: **ega**.
> Qarorlar: D-77 (rollar, RLS, Redis ACL), D-76 (worker rollari). Fayllar: `deploy/postgres/` (`roles.sql`, `grants.sql`, `pg_hba.conf`,
> `verify-roles/`), `deploy/env/redis-users.acl.example`, `deploy/redis/redis.conf`.

Runtime **hech qachon** superuser (`ggpin`) yoki jadvallar egasi (`ggpin_owner`) bilan ishlamaydi — xato tuzatish yoki qaytarish paytida ham.
`preflight.sh` buni FAIL qiladi, `pg_hba.conf` esa superuser’ni TCP orqali umuman qabul qilmaydi.

```bash
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"   # fayllar: compose.env dagi COMPOSE_FILE (-f yo‘q: overlay’lar tushib qolmasin)
E="sudo bash /opt/ggpin/vps/env-set.sh"
P=/run/ggpin-pw                                   # parol fayllari faqat RAM’da (tmpfs), oxirida o‘chiriladi
```

## A. Birinchi o‘rnatish (yangi VPS, hali ma’lumot yo‘q)

**0. Image’lar va env fayllar.** `compose.env` README-2 12-qadamdagidek tayyor bo‘lishi kerak. Compose loyihani yuklaganda **har bir**
`env_file` mavjud bo‘lishini talab qiladi (`config postgres` ham worker.env bo‘lmasa yiqiladi — S6-F sinovi). Shuning uchun nusxalar
birinchi qadamdan oldin olinadi:

```bash
sudo chown root:root /etc/ggpin && sudo chmod 0700 /etc/ggpin && sudo chmod 0600 /etc/ggpin/compose.env
for s in api worker bankfeed migrate; do        # mavjud env fayl ustidan yozilmaydi
  sudo test -e /etc/ggpin/$s.env || sudo install -m 0600 -o root -g root /opt/ggpin/env/$s.env.example /etc/ggpin/$s.env
done
$C pull                                           # faqat digest bilan (compose.env); VPS’da build yo‘q
```

**1. Faqat Postgres va `roles.sql`** (superuser, konteyner ichidagi socket; idempotent):

```bash
$C up -d postgres
sudo cat /opt/ggpin/postgres/roles.sql | $C exec -T postgres psql -X -v ON_ERROR_STOP=1 -U ggpin -d ggpin
```

**2. Postgres parollari (4 ta rol).** Har biri 256 bit tasodifiy, faylga to‘g‘ridan-to‘g‘ri. `\password` parolni **mijoz tomonida**
scram-sha-256 ga aylantiradi: serverga, logga va `pg_stat_activity` ga faqat xesh boradi. Parol TTY o‘rniga root fayldan pipe orqali
beriladi (`exec -T` da TTY yo‘q, psql so‘rovni stdin’dan o‘qiydi) — shuning uchun u ekranga ham, buyruq qatoriga ham chiqmaydi va env faylga
qayta terilmasdan aynan o‘sha baytlar bilan tushadi. Fayl oxiridagi yangi qator `tr -d '\n'` bilan olib tashlanadi (faylni `sudo cat` o‘qiydi: `$P` 0700 root, `<` ni esa oddiy shell ochardi): aks holda
`cat` + `echo` bo‘sh qator beradi va psql ikkinchi so‘rovga bo‘sh parol oladi («passwords didn't match», 2026-12-10).

```bash
sudo install -d -m 0700 -o root -g root $P
for r in owner api fulfillment bankfeed; do
  openssl rand -hex 32 | sudo install -m 0400 -o root -g root /dev/stdin $P/pg_$r
  { printf '\\password ggpin_%s\n' "$r"; sudo cat $P/pg_$r | tr -d '\n'; echo; sudo cat $P/pg_$r | tr -d '\n'; echo; } \
    | $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U ggpin -d ggpin \
    || { echo "ggpin_$r: \\password FAILED — stop (fix, then rerun this loop: it is idempotent)"; break; }
done
```

Xato bo‘lsa sikl to‘xtaydi (CR #8): parol fayli bor, lekin rolda o‘rnatilmagan holat env faylga o‘tib ketmasin.

Ekranda faqat `Enter new password for user ...` so‘rovlari ko‘rinadi. Qo‘lda terish ham mumkin (TTY): `$C exec postgres psql -U ggpin -d ggpin`,
`\password ggpin_api` — lekin keyin o‘sha parol env faylga `env-set.sh --tty` bilan kiritiladi va kamida 32 belgi bo‘lishi shart.

**3. Redis parollari va ACL fayli** (COMPOSE.md «Redis users»). `ops` paroli doimiy faylda qoladi (preflight o‘qiydi), qolganlari `$P` da:

```bash
openssl rand -hex 32 | sudo install -m 0400 -o root -g root /dev/stdin /etc/ggpin/redis_ops_password
for u in api worker bankfeed; do openssl rand -hex 32 | sudo install -m 0400 -o root -g root /dev/stdin $P/redis_$u; done
acl=$(cat /opt/ggpin/env/redis-users.acl.example)
for u in ops api worker bankfeed; do
  f=$P/redis_$u; [ "$u" = ops ] && f=/etc/ggpin/redis_ops_password
  h=$(sudo cat "$f" | tr -d '\n' | sha256sum | cut -c1-64)          # xesh sir emas (256-bit paroldan)
  acl=$(printf '%s\n' "$acl" | sed "s/<sha256-of-$u-password>/$h/")
done
if printf '%s\n' "$acl" | grep -q '<'; then echo "STOP: ACL’da <...> qoldi, fayl yozilmadi"
else printf '%s\n' "$acl" | sudo install -m 0400 -o 999 -g 999 /dev/stdin /etc/ggpin/secrets/redis_users.acl; fi
```

**4. Env fayllardagi sirlar** — har biri `env-set.sh` bilan (`NAME='qiymat'` ko‘rinishida yoziladi: compose uni so‘zma-so‘z o‘qiydi), parol
ko‘rinmaydi. Glob (`*`) root bo‘lmagan shell’da ochilmasligi uchun `$P` ni tozalash `sudo sh -c` ichida:

```bash
$E /etc/ggpin/migrate.env  DATABASE_URL --db-url ggpin_owner       $P/pg_owner
$E /etc/ggpin/api.env      DATABASE_URL --db-url ggpin_api         $P/pg_api
$E /etc/ggpin/worker.env   DATABASE_URL --db-url ggpin_fulfillment $P/pg_fulfillment
$E /etc/ggpin/bankfeed.env DATABASE_URL --db-url ggpin_bankfeed    $P/pg_bankfeed
$E /etc/ggpin/api.env      REDIS_URL --redis-url api      $P/redis_api
$E /etc/ggpin/worker.env   REDIS_URL --redis-url worker   $P/redis_worker
$E /etc/ggpin/bankfeed.env REDIS_URL --redis-url bankfeed $P/redis_bankfeed
sudo sh -c 'shred -u /run/ggpin-pw/* && rmdir /run/ggpin-pw'   # parollar endi faqat env fayllarda (bo‘sh bo‘lmagan $P — preflight FAIL)
```

Qolgan sirlar — SECRETS.md 2-jadval (`--random-b64url`, `--tty`); sir bo‘lmagan, lekin `<...>` turgan qiymatlar (`ADMIN_TELEGRAM_IDS`,
`OWNER_ALERT_CHAT_ID`, `BETA_ALLOWLIST_TELEGRAM_IDS`, `BANK_FEED_*_BOT_ID`, `TON_API_ENDPOINT`) ham `--tty` bilan. `BETA_ALLOWLIST_TELEGRAM_IDS` —
yopiq beta foydalanuvchilarining raqamli Telegram id’lari (vergul bilan, ega va sherik ham); `BETA_MODE=closed` da u bo‘sh yoki
`<...>` bo‘lsa api ishga tushmaydi. Public launch’da `BETA_MODE=open` (D-73 (12)). Hali qiymati yo‘q qatorlar (`TON_MNEMONIC_ENC`,
`BANK_FEED_SESSION_ENC`, ... — production boot placeholder’ni rad etadi) **muharrirsiz** o‘chiriladi: fayl ekranga ham, `/var/tmp` ga ham
chiqmaydi. Ular keyin SECRETS.md 3-bo‘limda yoziladi.

```bash
for s in api worker bankfeed migrate; do
  for n in $(sudo sed -n -E "s/^[[:space:]]*([A-Z0-9_]+)=.*<[^>]*>.*/\1/p" /etc/ggpin/$s.env); do $E /etc/ggpin/$s.env "$n" --unset; done
done
```

**Bank bot ID pin’i** (SA L-4): `BANK_FEED_HUMO_BOT_ID`/`BANK_FEED_UZCARD_BOT_ID` qaysi bot xabari hamyonga pul yozishini belgilaydi. Ular
Telegram’dagi rasmiy Humo/Uzcard botlari bilan solishtirilgach (ikkala sherik), **bir marta** root pin fayliga yoziladi; keyin
`bankfeed.env` dagi qiymat pin’dan farq qilsa `preflight.sh` FAIL beradi (ID’ni o‘zgartirish — pin’ni ham ataylab qayta yozish):

```bash
sudo install -d -m 0700 -o root -g root /etc/ggpin/pins
$E /etc/ggpin/bankfeed.env BANK_FEED_HUMO_BOT_ID --check || echo "STOP: bankfeed.env lint’dan o‘tmadi (yashirin qator bo‘lishi mumkin)"
B=$(sudo grep -E "^BANK_FEED_(HUMO|UZCARD)_BOT_ID='?[0-9]{5,15}'?$" /etc/ggpin/bankfeed.env)   # faqat raqam: <...> emas (ID sir emas)
if $E /etc/ggpin/bankfeed.env BANK_FEED_HUMO_BOT_ID --check >/dev/null 2>&1 \
  && [ "$(printf '%s\n' "$B" | grep -c '^BANK_FEED_HUMO_BOT_ID=')" = 1 ] && [ "$(printf '%s\n' "$B" | grep -c '^BANK_FEED_UZCARD_BOT_ID=')" = 1 ]
then printf '%s\n' "$B" | sudo install -m 0600 -o root -g root /dev/stdin /etc/ggpin/pins/bank-bots
else echo "STOP: bankfeed.env da ikkala BOT_ID bittadan va 5–15 raqam bo‘lishi shart — pin yozilmadi"; fi
```

**5. Preflight (migratsiya va `up` dan oldin):** `sudo bash /opt/ggpin/vps/preflight.sh` → `SUMMARY fail=0`. Tekshiradi: har env faylda o‘z
roli (`api` → `ggpin_api`, `worker` → `ggpin_fulfillment`, `bankfeed` → `ggpin_bankfeed`, `migrate` → `ggpin_owner`) va o‘z Redis
foydalanuvchisi; DB paroli ≥ 32, Redis paroli ≥ 64 hex; parollar takrorlanmaydi; har `REDIS_URL` paroli ACL xeshiga mos; ACL fayli repo
namunasidan faqat xeshlar bilan farq qiladi (`default off`, `~*`/`allkeys`/`&*` yo‘q); env fayllarda begona sir nomlari yo‘q;
`/etc/ggpin` 0700 root, symlink yo‘q, fayllar 0400/0600.

**6. Redis** (birinchi start ACL bilan): `$C up -d redis`. Mavjud stack’da — B-bo‘lim (texnik oyna).

**7. Migratsiya** (`prisma migrate deploy` + `grants.sql`, `ggpin_owner` bilan): `$C --profile migrate run --rm migrate`.
`deadlock detected` (40P01) chiqsa — eski ilova jadvallarni boshqa tartibda qulflagan (S6-C CR #2): buyruqni **qayta** ishga tushiring, ikkala
qadam idempotent. `grants.sql` qarori yo‘q jadvalni ko‘rsa rad etadi — bu migratsiya va grants birga yangilanmagan degani: to‘xtang.

**8. Hammasi:** `$C up -d`.

**9. Preflight (`up` dan keyin):** `sudo bash /opt/ggpin/vps/preflight.sh --expect-running` → `fail=0`. Qo‘shimcha:
`verify-roles` (`verify-roles/*.sql`, hozir 7 fayl, bitta psql sessiyasida, `ON_ERROR_STOP=1`, superuser socket orqali, read-only tranzaksiya, faqat katalog so‘rovlari);
`ops` orqali `ACL DRYRUN` matritsasi (R1–R11 shakli; hech narsa bajarilmaydi va `ACL LOG` ga yozilmaydi); `ACL LOG` bo‘sh; Postgres logida
start’dan beri `permission denied`, RLS, parol xatosi yo‘q (healthcheck’ning `127.0.0.1` reject qatori bundan mustasno).

**Log skani FAIL bo‘lsa** (Postgres logi yoki `ACL LOG`): (1) chiqqan qatorlarni ega jurnaliga ko‘chiring (kim — `user@db` yoki `user=`, nima —
jadval yoki kalit, qachon); (2) sababni toping: yetishmayotgan grant yoki ACL naqshi → repo’da tuzatib, 7-qadam yoki B-3 orqali qo‘llang;
noto‘g‘ri parol → qaysi servis ekanini toping (`env-set` bilan qayta yozing) yoki begona urinish bo‘lsa — SECRETS.md 4 (almashtirish);
(3) skan konteyner start’idan beri hisoblaydi, shuning uchun eski qatorlar qayta ishga tushirishgacha qoladi: tuzatilgach kam yuklangan vaqtda
**rejali** `$C restart postgres` (yoki `redis` — keyin `up -d --force-recreate --no-deps api worker bankfeed`) va preflight’ni qayta yurgizing. (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
`ACL LOG RESET` yoki logni o‘chirish bilan yashirilmaydi.

**10. Oflayn zaxira:** SECRETS.md 5-bo‘lim (shifrlangan to‘plam, ikkita USB, tiklash mashqi).

## B. Mavjud stack’ni yangilash (ACL yoki rollar o‘zgarganda)

Tartib: **kod avval, ACL oxirida** (COMPOSE.md). Eski ACL va eski grants nusxasi avval saqlanadi:

```bash
sudo install -d -m 0700 -o root -g root /etc/ggpin/rollback
sudo install -m 0400 -o root -g root /etc/ggpin/secrets/redis_users.acl /etc/ggpin/rollback/redis_users.acl.$(date -u +%FT%H%MZ)
sudo grep '^MIGRATE_IMAGE=' /etc/ggpin/compose.env \
  | sudo install -m 0400 -o root -g root /dev/stdin /etc/ggpin/rollback/migrate-image.$(date -u +%FT%H%MZ)
```

`/etc/ggpin` ostidagi har yangi fayl `install -m 0400|0600 -o ... /dev/stdin` yoki `env-set.sh` bilan yaratiladi — `tee`/`>` emas
(ular 0644 qiladi va `preflight.sh` L-4 tekshiruvi FAIL beradi).

1. Yangi digest’lar `compose.env` da → `$C pull` → `preflight.sh` → `$C --profile migrate run --rm migrate` → `$C up -d api`, keyin
   `$C up -d worker bankfeed` (eski fulfillment/bankfeed endi `bull:notify` ga yozmaydi). (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
2. **`bull:notify` bo‘shashini kutish** (I-4): api uni iste’mol qilishda davom etadi. Hammasi `0` bo‘lsin:

   ```bash
   # Parol: oxirgi REDIS_URL qatorining 3-«:» maydoni, «@» gacha — faqat pipe’ga, ekranga emas.
   { printf 'AUTH api '; sudo grep '^REDIS_URL=' /etc/ggpin/api.env | tail -n 1 | cut -d@ -f1 | cut -d: -f3 | tr -d "'\"\r\n"; echo
     printf 'LLEN bull:notify:wait\nLLEN bull:notify:active\nZCARD bull:notify:delayed\nZCARD bull:notify:prioritized\n'; } \
     | $C exec -T redis redis-cli
   ```

3. Kam yuklangan vaqtda: yangi ACL fayli (parollar o‘zgarmasa — B-1, yangi parollar bilan — A-3) → `$C restart redis` → `$C up -d --force-recreate --no-deps api worker bankfeed`. (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
4. `preflight.sh --expect-running` → `fail=0`. `ACL LOG` da yozuv bo‘lsa — kerakli kalit naqshi yetishmayapti (COMPOSE.md), `ACL LOG RESET`
   bilan yashirilmaydi.
5. Bank bot ID o‘zgarsa (bank botni almashtirsa yoki sherik chiqqanda qayta tekshiruv): yangi ID Telegram’da ikkala sherik bilan
   tasdiqlanadi → `$E /etc/ggpin/bankfeed.env BANK_FEED_HUMO_BOT_ID --tty` (yoki UZCARD) → A-4 dagi pin bloki qayta → `preflight.sh`.

### B-1. Faqat kalit naqshi qo‘shilganda (parollar o‘zgarmaydi)

A-3 bu yerda ishlatilmaydi: u yangi parollar yasaydi. Yangi fayl = repo shabloni + o‘rnatilgan fayldagi **mavjud xeshlar**. Naqsh olib
tashlanayotgan bo‘lsa — B tartibi. Ekranga parol ham, xesh ham chiqmaydi. Tartib:

1. Relizning `deploy/` fayllari `/opt/ggpin` ga tushadi (deploy’ning odatdagi fayl qadami). Yangi shablon ham, yangi qatorlarni biladigan
   `vps/preflight-live.sh` ham shu bilan keladi — alohida ko‘chirish kerak emas.
2. **1–3-bloklar**: ACL fayli almashadi, lekin Redis **restart qilinmaydi** — u xotiradagi eski huquqlar bilan ishlayveradi. Bu deploy’dan
   oldin bo‘lishi shart: shablon yangi, o‘rnatilgan fayl eski qolsa `preflight.sh` FAIL beradi va deploy migratsiyagacha to‘xtaydi.
3. **Deploy** (migratsiya + `grants.sql`, keyin servislar). Redis hali eski huquqlarda, shuning uchun deploy oxiridagi `--expect-running` da
   **kutilgan** FAIL’lar: yangi naqshlarning `ACL DRYRUN` qatorlari (2026-12-17 relizida 5 ta) va bitta `ACL LOG has … entries`. `ACL LOG` da faqat
   `username=api` va shu relizda qo‘shilayotgan kalitlar bo‘lsin (2026-12-17: `adm:login-cleanup`, `adm:login-fail:…`, `adm:session-ip:…`,
   `adm:alert:…`). Boshqa foydalanuvchi, boshqa kalit yoki boshqa FAIL bo‘lsa — to‘xtang.
   2- va 3-qadam orasida Redis o‘zi qayta ishga tushsa, do‘kon ishlayveradi; faqat Postgres logida bitta `permission denied` qolishi mumkin.
4. **4–5-bloklar**: restart va tekshirish. Yangi kalitlar faqat shu yerda ochiladi, ya’ni ular yoqadigan kod kerakli `GRANT` larni topadi.

1–3-bloklar bitta shell’da; 4–5-bloklar yangi shell’da ham ishlaydi (faqat `C` kerak, yuqoridagidek).

**1. Tayyorlash** (hech narsa o‘zgarmaydi). `diff` faqat kutilgan `> api ~...` qatorlarini ko‘rsatishi kerak, `<` qatori bo‘lmasin:

```bash
T=/opt/ggpin/env/redis-users.acl.example; F=/etc/ggpin/secrets/redis_users.acl; TS=$(date -u +%FT%H%MZ)
view() { sudo cat "$1" | sed -E 's/#(<[^>]*>|[0-9a-f]{64})/#H/g' | awk '{for (i = 3; i <= NF; i++) print $2, $i}' | sort; }
hashes() { sudo awk '{for (i = 3; i <= NF; i++) if ($i ~ /^#/) print $2, $i}' "$1" | sort | sha256sum; }
sudo awk 'NR == FNR {for (i = 3; i <= NF; i++) if ($i ~ /^#/) h[$2] = $i; next}
  {for (i = 3; i <= NF; i++) if ($i ~ /^#</) $i = h[$2]; print}' "$F" "$T" \
  | sudo install -m 0400 -o 999 -g 999 /dev/stdin "$F.new"
diff <(view "$F") <(view "$F.new")
if [ "$(hashes "$F")" = "$(hashes "$F.new")" ] && diff -q <(view "$T") <(view "$F.new") >/dev/null
then echo "OK: xeshlar saqlandi, huquqlar shablonniki"; else echo "STOP"; sudo rm -f "$F.new"; fi
```

**2. Sinov yuklash** (alohida, tarmoqsiz konteyner; prod Redis’ga tegmaydi). Xato ACL bilan Redis ko‘tarilmaydi, shuning uchun avval bu yerda —
`PONG` chiqsin, aks holda to‘xtang:

```bash
sudo docker run --rm --pull never --network none --user 999:999 -v "$F.new:/a.acl:ro" --entrypoint sh \
  "$(sudo docker inspect -f '{{.Config.Image}}' "$($C ps -q redis)")" -c 'redis-server --port 0 --unixsocket /tmp/s --save "" \
  --aclfile /a.acl --daemonize yes >/dev/null; sleep 1; redis-cli -s /tmp/s --no-auth-warning --user healthcheck --pass x ping'
```

**3. Faylni almashtirish** (Redis restart qilinmaydi). Joyida yoziladi, `mv`/`install` emas: konteynerga bitta fayl ulangan, yangi inode’da
restart yiqilishi mumkin (Docker Desktop sinovida yiqildi). `ALMASHDI` chiqsin. Ikkinchi marta bajarilsa `STOP` beradi va hech narsaga tegmaydi:

```bash
put() { sudo sh -c 'test -s "$1" && cat "$1" > "$2" && cmp -s "$1" "$2"' _ "$1" "$2"; }   # egasi, 0400 va inode saqlanadi
B=/etc/ggpin/rollback/redis_users.acl.$TS
if ! sudo test -s "$F.new"; then echo "STOP: $F.new yo‘q yoki bo‘sh, hech narsa o‘zgarmadi: 1-blokdan boshlang"
elif sudo test -e "$B"; then echo "STOP: $B allaqachon bor, hech narsa o‘zgarmadi: bir daqiqadan keyin 1-blokdan boshlang"
elif ! { sudo install -d -m 0700 -o root -g root /etc/ggpin/rollback && sudo install -m 0400 -o root -g root "$F" "$B" && sudo cmp -s "$F" "$B"; }
then echo "STOP: zaxira yozilmadi (disk?), ACL fayli o‘zgarmadi"; sudo rm -f "$B"
elif put "$F.new" "$F"; then sudo rm -f "$F.new"; echo "ALMASHDI. Zaxira: $B"
else echo "STOP: $F TO‘LIQ YOZILMADI. Redis’ni restart QILMANG, pastdagi «Qaytarish» ni bajaring. Zaxira: $B"; fi
```

→ shu yerda **deploy**.

**4. Restart** (deploy’dan keyin, sokin vaqtda; uzilish bir necha soniya). (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
Oldin: `aof_enabled:1`, `aof_last_write_status:ok` va `bull:fulfill-order:active` (birinchi son) `0` bo‘lsin — buyurtma yuborilayotgan payt
restart qilinmaydi:

```bash
asapi() { { printf 'AUTH api '; sudo grep '^REDIS_URL=' /etc/ggpin/api.env </dev/null | tail -n 1 | cut -d@ -f1 | cut -d: -f3 | tr -d "'\"\r\n"
  echo; cat; } | $C exec -T redis redis-cli | tr -d '\r'; }
state() { printf '%s\n' 'INFO persistence' 'LLEN bull:fulfill-order:active' 'LLEN bull:fulfill-order:wait' 'ZCARD bull:fulfill-order:completed' \
  'ZCARD bull:notify:completed' | asapi | grep -E '^(aof_enabled|aof_last_write_status):|^[0-9]+$'; }
state
```

Servislar qayta yaratilmaydi: parol o‘sha, ular o‘zi qayta ulanadi. Bankfeed tinglovchisi ~30 soniyagacha kech qaytishi mumkin (eski yetakchilik
qulfi tugashini kutadi); o‘sha paytdagi bank xabarlari yo‘qolmaydi, u qaytgach o‘qib oladi.

```bash
norm() { sudo sed -E 's/#(<[^>]*>|[0-9a-f]{64})/#H/g' "$1"; }
if cmp <(norm /opt/ggpin/env/redis-users.acl.example) <(norm /etc/ggpin/secrets/redis_users.acl)
then $C restart redis; sleep 15; $C ps redis; state      # (healthy); completed sonlari oldingidan kam emas
else echo "STOP: ACL fayli shablonga teng emas, restart qilinmadi: 3-blok yoki «Qaytarish»"; fi
```

**5. Tekshirish** (restart’dan ~1 daqiqa keyin): `sudo bash /opt/ggpin/vps/preflight.sh --expect-running` → `fail=0` (ACL DRYRUN matritsasi yangi
kalitlarni ham sinaydi, `ACL LOG` bo‘sh, Postgres logida `permission denied` yo‘q).

**Qaytarish** (Redis ko‘tarilmasa, servis `NOPERM` olsa yoki 3-blok yozishni tugatmagan bo‘lsa). O‘zgaruvchilarga tayanmaydi; `SANA` o‘rniga 3-blok
ko‘rsatgan (yoki `sudo ls /etc/ggpin/rollback` dagi) sana-vaqt. `YOZILDI` chiqsagina ikkinchi buyruq:

```bash
sudo sh -c 'O=/etc/ggpin/rollback/redis_users.acl.SANA; N=/etc/ggpin/secrets/redis_users.acl; test -s $O && cat $O > $N && cmp $O $N && echo YOZILDI'
sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env restart redis
```

Keyin `/opt/ggpin/env/` ga oldingi reliz shabloni qaytadi, aks holda `preflight.sh` farqni FAIL deb ko‘rsatadi. 3-blokdan keyin, restart’dan
oldin qaytarilsa ikkinchi buyruq kerak emas.

Restart navbatlarni yo‘qotmaydi: `redis.conf` da `appendonly yes` + RDB (`save ...`), ma’lumot `redisdata` volume’ida; `docker restart` SIGTERM
yuboradi va Redis chiqishdan oldin AOF’ni diskka yozadi (compose 30 s kutadi). Faqat `kill -9`/elektr uzilishida oxirgi ~1 soniya yo‘qolishi
mumkin (`appendfsync everysec`). Uzilish paytida navbatga tushmagan buyurtmani reconciler Postgres’dan qayta qo‘yadi.

## C. Qaytarish (rollback)

Kod va ACL bir-biriga bog‘langan: yangi ACL + eski kod = eski fulfillment `bull:notify` ga `NOPERM` oladi va egaga alert **jim** yo‘qoladi.
Shuning uchun tartib teskari: **avval eski ACL, keyin eski kod**.

**Istisno:** relizda naqsh va huquq faqat **qo‘shilgan** bo‘lsa (B-1), ACL ham, grants ham qaytarilmaydi: `rollback.sh` ning o‘zi yetarli, eski kod
yangi ACL bilan ishlaydi. Eski ACL qo‘yilsa, shablondan farqi uchun `rollback.sh` preflight’da rad etadi.

1. Eski ACL: B-1 dagi «Qaytarish» buyruqlari (faylni joyida yozadi, `cmp` bilan tekshiradi, keyin `restart redis`). `install`/`mv` emas: yangi
   inode’da restart yiqilishi mumkin.
2. `compose.env` da oldingi digest’lar → `$C up -d`. (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang)
3. Grants — **faqat qaytarilayotgan relizda yangi migratsiya bo‘lmasa** (sxema ikkala relizda bir xil): oldingi `MIGRATE_IMAGE` (o‘z
   `grants.sql` i bilan) → `$C --profile migrate run --rm migrate`. Relizda migratsiya **bo‘lgan** bo‘lsa, sxema orqaga qaytmaydi va eski
   `grants.sql` yangi jadval/ustunlarni bilmaydi: grants yangi relizdagidek qoladi, eski kod yangi sxemada ishlay olmasa — qaytarish emas,
   **oldinga tuzatish** (yangi reliz). Migratsiyalar orqaga qaytarilmaydi; `migrate reset` bu stack’da **hech qachon**.
4. `preflight.sh --expect-running` → `fail=0`.

**Taqiqlangan «tez yechim»lar:** env faylga superuser yoki `ggpin_owner` URL’ini qo‘yish; ACL’ga `~*`/`allkeys` qo‘shish; `grants.sql` ni
o‘chirib migratsiya qilish; `pg_hba.conf` ga superuser uchun `host` qatori. `permission denied` yoki `NOPERM` — grants/ACL’dagi yetishmayotgan
bitta qator: uni repo’da tuzatib, A-6 yoki B-3 orqali qo‘llang.

## D. Qoldiq xavflar (D-77, docs/10)

- `ggpin_owner` data tarmoqlaridan parol bilan kira oladi (`samenet`, SA L-3): parol 256 bit; `/32` yoki NOLOGIN oynasi — keyingi bo‘lak.
- Parollar konteyner env’ida (`docker inspect`, `/proc/<pid>/environ`) root uchun ko‘rinadi; scram va Redis AUTH urinishlarni sekinlashtirmaydi —
  himoya: 256-bit parol, ichki tarmoq, preflight’ning log skani.
- Har rol Redis’ni yuklab qo‘yishi mumkin (Lua, xotira, ulanishlar); `EVAL` hamma rolda — Redis 7.4.12 (7.4.9 dan keyingi ma’lum
  tuzatishlar yopilgan; `EVAL` qoldiq xavfi qabul qilingan, har Redis patch’ida qayta ko‘riladi; `docs/10-SECURITY.md`); `ops` `ACL LOG RESET` qila oladi (iz o‘chirish); BullMQ yangilanishida parent/dependency kalitlari qayta tekshiriladi.
