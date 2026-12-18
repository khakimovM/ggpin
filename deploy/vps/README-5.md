# Backup image’ni registry digest’iga o‘tkazish va `/etc/ggpin` ruxsatlari — runbook, 5-qism (11-bosqich)

> 1-qism: [README.md](README.md), 2-qism: [README-2.md](README-2.md), DB rollari: [README-3.md](README-3.md), admin: [README-4.md](README-4.md).
> Kim bajaradi: **ega**. Backup tizimi: [../backup/RESTORE.md](../backup/RESTORE.md), release: [../RELEASE.md](../RELEASE.md).

**Nega.** `preflight.sh` har ggpin image’i `ghcr.io/<owner>/ggpin-<nom>@sha256:<64 hex>` bo‘lishini talab qiladi (D-73 (5)). Ishga
tushirish kuni `backup`, `backup-init`, `backup-restore` VPS’da yig‘ilgan lokal `ggpin-backup:27001b3` dan ishlayapti — preflight’dagi
backup FAIL’lari shundan. Endi Release workflow `deploy/backup/Dockerfile` ni boshqa image’lar bilan bir xil yo‘l bilan yig‘adi (staging
yig‘adi, production o‘sha digest’ni oladi) va manifestga `BACKUP_IMAGE=` qatorini yozadi. Hech bir deploy skripti backup konteynerini
almashtirmaydi: bu — shu runbook, qo‘lda, backup oynasidan tashqarida.

O‘zgarmaydigan narsalar: restic repo (`BACKUP_RESTIC_REPOSITORY`), parol va kalit fayllari (`/etc/ggpin/secrets/*`), volume’lar
(`wal_archive`, `backup_state`, `backup_scratch`, `restic_cache`), jadval (`BACKUP_DAILY_AT`). `compose.env` da faqat **bitta qator**
o‘zgaradi: `BACKUP_IMAGE=`.

Har blokdan keyin ekranni o‘qing. `STOP:` chiqsa — keyingi bloklar o‘zi ishlamaydi (`go` tekshiradi), qulf bo‘shatiladi; `STOP` qatorini
yuboring.

---

## 0. Tartib (bir marta)

1. PR merge bo‘ladi, keyin Release: `staging`, so‘ng `production` (RELEASE.md §2). Production manifestida
   `BACKUP_IMAGE=ghcr.io/<owner>/ggpin-backup@sha256:…` bo‘ladi.
2. Production deploy — odatdagi yo‘l: shu release’ning `deploy/` daraxti `/opt/ggpin` ga (lokal `ggpin-deploy/0-files.sh`), keyin
   `2-deploy.sh <sha>`. Bu skript `/opt/ggpin/release-lib.sh` ning `check_manifest` i bilan manifestni tekshiradi: **eski**
   `release-lib.sh` `BACKUP_IMAGE` ni «unexpected key» deb rad etadi, shuning uchun `deploy/` va manifest bitta release’dan bo‘lishi
   shart. `2-deploy.sh` backup image’ni pull qilmaydi va tekshirmaydi (`backup_image_check` faqat repo’dagi `deploy.sh` da; u esa D-104
   FAIL’lari turganda 4-qadamda — preflight’da — to‘xtaydi). Shuning uchun quyidagi 1-bo‘lim NEW’ni o‘zi pull qilib tekshiradi.
3. Deploy tugagach, boshqa vaqtda (3-bo‘limdagi oyna) — 1–5-bo‘limlar, ketma-ket, bitta shell’da.

Eski manifestlar (`BACKUP_IMAGE` siz) ham qabul qilinadi: rollback ularga ishlaydi va backup image’ga tegmaydi.

## 1. Root shell, deploy qulfi, NEW’ni tekshirish

`sudo --preserve-env=SSH_CONNECTION -s`, keyin `tmux new -s bimg` (SSH uzilsa: `tmux attach -t bimg`). Qulf — deploy/rollback’ning o‘zi
(`/var/lib/ggpin/releases/lock`): shell ochiq va qulf ushlangan paytda deploy ham, rollback ham boshlanmaydi.

```bash
G=ggpin E=/etc/ggpin/compose.env S=/var/lib/ggpin/releases OK=1 LOCKED=0
C="docker compose -p $G --env-file $E"
# Kunlik backup ishlari (wal-ship emas): bo‘sh chiqishi kerak. Konteyner ishlamasa exec xato qaytaradi.
jobs_now() { $C exec -T backup sh -c 'ps -o args | grep -E "pg[-_]basebackup|pg[-_]dum[p]|redis-cop[y]|restic (forget|prune|chec[k])"; exit 0'; }
stop() { echo "STOP: $*"; OK=0; exec 9>&-; LOCKED=0; }
go() { [ "$OK" = 1 ] && [ "$LOCKED" = 1 ] || { echo "STOP: oldingi qadam o‘tmagan — bu blok bajarilmadi"; return 1; }; }
kv() { awk -v k="$1" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' "$2"; }
exec 9>"$S/lock" && flock -n 9 && LOCKED=1 || stop "deploy yoki rollback ishlayapti (qulf band)"
TS=$(date -u +%Y%m%dT%H%M%SZ)
OLD=$(kv BACKUP_IMAGE "$E")              # kutilgan: ggpin-backup:27001b3
NEW=$(kv BACKUP_IMAGE "$S/current.env")  # 2-deploy.sh yozgan manifest (bo‘sh bo‘lsa: /root/rel.manifest)
REL=$(kv GGPIN_RELEASE "$S/current.env")
printf 'OLD=%s\nNEW=%s\nREL=%s\n' "$OLD" "$NEW" "$REL"
```

```bash
go && {
  printf '%s' "$NEW" | grep -qE '^ghcr\.io/[a-z0-9-]+/ggpin-backup@sha256:[0-9a-f]{64}$' || stop "NEW registry digest emas"
  [ "$OK" = 1 ] && { docker pull -q "$NEW" >/dev/null || stop "NEW pull bo‘lmadi"; }
  [ "$OK" = 1 ] && { [ "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$NEW")" = "$REL" ] \
    || stop "NEW revision label ≠ GGPIN_RELEASE ($REL)"; }
  [ "$OK" = 1 ] && { docker image inspect "$OLD" >/dev/null 2>&1 || stop "eski image $OLD yo‘q: qaytish yo‘li yo‘q"; }
  # Paket private: tokensiz o‘qish rad etilishi shart (L-6).
  [ "$OK" = 1 ] && { d=$(mktemp -d); docker --config "$d" manifest inspect "$NEW" 2>&1 | grep -qiE 'denied|unauthorized|forbidden' \
    || stop "NEW tokensiz o‘qildi yoki javob kutilmagan: ggpin-backup paketi private emasmi?"; rm -rf "$d"; }
  [ "$OK" = 1 ] && echo "1-bo‘lim OK"
}
```

## 2. Yangi image eski bilan bir xil mazmunda ekanini tekshirish (host’da)

Har image’dan skriptlar (`/opt/backup`) va ikki binar (`restic`, `pg_dump`) vaqtinchalik katalogga ko‘chiriladi va xesh **host’ning**
`sha256sum` i bilan olinadi (image ichidagi vositalarga ishonmasdan); konteyner va katalog o‘chiriladi:

```bash
fp() { # <image>: 1-qator bin/+sql/ xeshi, keyin restic, pg_dump xeshlari va ishga tushirish sozlamalari
  local c d rc; d=$(mktemp -d) && c=$(docker create --pull never "$1") || { rm -rf "$d"; return 1; }
  docker cp "$c:/opt/backup" "$d/backup" && docker cp -L "$c:/usr/local/bin/restic" "$d/restic" \
    && docker cp -L "$c:/usr/local/bin/pg_dump" "$d/pg_dump"; rc=$?
  docker rm -v "$c" >/dev/null
  [ "$rc" = 0 ] && (cd "$d/backup" && find bin sql -type f | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-16) \
    && (cd "$d" && sha256sum restic pg_dump | cut -c1-16) \
    && docker image inspect -f '{{json .Config.Cmd}}{{json .Config.Entrypoint}}{{.Config.User}}{{json .Config.Env}}' "$1"; rc=$?
  rm -rf "$d"; return $rc
}
go && {
  A=$(fp "$OLD") && B=$(fp "$NEW") || stop "barmoq izi olinmadi"
  [ "$OK" = 1 ] && { printf 'OLD:\n%s\nNEW:\n%s\n' "$A" "$B"; [ "$A" = "$B" ] || stop "OLD va NEW mazmuni farq qiladi"; }
  [ "$OK" = 1 ] && { [ "$(printf '%s\n' "$B" | head -n 1)" = 21e1e79ea56b5f26 ] || stop "bin/+sql/ xeshi 27001b3 dagidan farq qiladi"; }
  [ "$OK" = 1 ] && { [ "$(docker image inspect -f '{{index .Config.Labels "uz.ggpin.source-tree"}}' "$NEW")" \
    = 38df2e961e560e2f05f91b53b4761935af98681f20cfaf039dda6a3e754d17c6 ] || stop "source-tree label kutilganidek emas"; }
  [ "$OK" = 1 ] && echo "2-bo‘lim OK"
}
```

Kutilgan qiymatlar qanday olingan (kompyuterda, repo’dan; `deploy/backup` ning `Dockerfile`, `bin/`, `sql/` `27001b3` dan beri o‘zgarmagan,
ikkala commit uchun bir xil chiqadi):

- `21e1e79ea56b5f26`: `git archive 27001b3 deploy/backup | tar -x -C <tmp>`, keyin `<tmp>/deploy/backup` da
  `find bin sql -type f | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-16` — Linux `sha256sum` formati (`<xesh>␠␠<yo‘l>`);
  Git Bash `*<yo‘l>` chiqaradi, u yerda `| sed 's/ \*/  /'` qo‘shiladi.
- `38df2e96…`: `git ls-tree -r <commit> -- deploy/backup/Dockerfile deploy/backup/bin deploy/backup/sql | sha256sum` —
  `release-images.sh` label’ni aynan shunday hisoblaydi.
- `restic` va `pg_dump` qatorlari: base image’lar Dockerfile’da digest bilan qotirilgan, OLD = NEW bo‘lishi kifoya.
- Oxirgi qator — image’ning `Cmd`, `Entrypoint`, `User`, `Env` sozlamalari: OLD = NEW (bir xil Dockerfile).

`deploy/backup` keyinroq o‘zgargan release’da 2-bo‘lim `STOP` beradi — bu kutilgan: o‘zgarishni ko‘rib chiqib, yangi qiymatlarni so‘rang.

## 3. Oldingi holat: sog‘lik + bitta snapshot read-back (eski image bilan)

**Vaqt:** `BACKUP_DAILY_AT` (standart 21:30 UTC = 02:30 Toshkent) dan kamida 1 soat oldin yoki kunlik ish tugagandan keyin; yakshanba
kechasi emas (prune + check). Tavsiya: Toshkent 10:00–18:00.

```bash
health() { # backup ishlayapti, wal < 180 s, err.json yo‘q
  [ -n "$($C ps --status running -q backup)" ] || return 1
  $C exec -T backup sh -c 'now=$(date +%s); rc=0; cat /backup-state/daily.last_date
    for f in /backup-state/*.ok.json; do a=$(sed -n "s/.*\"at\":\([0-9]*\).*/\1/p" "$f"); echo "${f##*/} $((now - a)) s oldin"; done
    a=$(sed -n "s/.*\"at\":\([0-9]*\).*/\1/p" /backup-state/wal.ok.json); [ $((now - a)) -lt 180 ] || rc=1
    ls /backup-state/*.err.json 2>/dev/null && rc=1; exit $rc'
}
readback() { # <snapshot|latest>; o‘qish compose.env dagi backup-restore image’i bilan, vaqtinchalik volume’ga
  local v=${G}_readback_$TS rc=1
  docker volume create "$v" >/dev/null \
    && docker run --rm --pull never --network none --user 0:0 -v "$v:/v" --entrypoint chown "$(kv BACKUP_IMAGE "$E")" 70:70 /v \
    && $C run --rm --no-deps -v "$v:/rb" backup-restore /opt/backup/bin/restore-fetch.sh dump /rb "$1" && rc=0
  docker volume rm "$v" >/dev/null 2>&1; echo "read-back rc=$rc"; return $rc
}
leftover() { # readback volume qolmasin (L-4)
  docker volume ls -q --filter name=${G}_readback_ | xargs -r docker volume rm >/dev/null
  [ -z "$(docker volume ls -q --filter name=${G}_readback_)" ]
}
go && { date -u +'%a %H:%M UTC'; echo "BACKUP_DAILY_AT=$(kv BACKUP_DAILY_AT "$E")  (bo‘sh = 21:30)"; health || stop "backup sog‘ligi (oldin)"; }
go && { readback latest || stop "read-back (oldin) o‘tmadi"; }
leftover || stop "readback volume qoldi"
go && echo "3-bo‘lim OK"
```

Kutilgan: `wal.ok.json` < 180 s, `dump`/`base`/`redis` < 26 soat, err.json yo‘q, `read-back rc=0` (snapshot qatori va `/rb/scratch/dump`).

## 4. Almashtirish (faqat `BACKUP_IMAGE` qatori)

**4.1** Dalil nusxasi va yangi fayl (boshqa qatorlar bayt-bayt o‘sha):

```bash
go && {
  install -m 0600 -o root -g root "$E" "$E.before-backup-image-$TS" || stop "nusxa olinmadi"
  [ "$OK" = 1 ] && { GGPIN_REF="$NEW" awk 'index($0, "BACKUP_IMAGE=") == 1 { print "BACKUP_IMAGE=" ENVIRON["GGPIN_REF"]; next } { print }' "$E" \
    | install -m 0600 -o root -g root /dev/stdin "$E.new" || stop "yangi fayl yozilmadi"; }
  [ "$OK" = 1 ] && diff "$E" "$E.new"
}
```

**4.2** Faqat ma’lumot uchun — hozir kunlik ish ketyaptimi (bo‘sh bo‘lishi kerak; har daqiqalik `wal-ship` mumkin, u SIGTERM’da
tugatiladi). Haqiqiy tekshiruv 4.3 zanjirining ichida, `mv` dan bir lahza oldin qaytadan bajariladi:

```bash
go && echo "kunlik ishlar: [$(jobs_now)]"
```

**4.3** Bitta zanjir: hammasi o‘tsa almashtiradi, bittasi o‘tmasa hech narsa qilmaydi va qulfni bo‘shatadi (konteynerga exec bo‘lmasa
ham — to‘xtaydi):

```bash
{ [ "$OK" = 1 ] && [ "$LOCKED" = 1 ] && J=$(jobs_now) && [ -z "$J" ] \
  && [ "$(grep -c '^BACKUP_IMAGE=' "$E.new")" = 1 ] \
  && [ "$(diff "$E" "$E.new" | grep -c '^[<>]')" = 2 ] \
  && [ "$(diff "$E" "$E.new" | grep '^<')" = "< BACKUP_IMAGE=$OLD" ] \
  && [ "$(diff "$E" "$E.new" | grep '^>')" = "> BACKUP_IMAGE=$NEW" ] \
  && env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root docker compose -p $G --profile '*' --env-file "$E.new" config -q \
  && mv -f "$E.new" "$E" \
  && $C up -d --no-deps backup-init backup \
  && echo "4.3 OK"; } \
|| { rm -f "$E.new"; stop "almashtirish bajarilmadi. compose.env da hozir: $(kv BACKUP_IMAGE "$E") — NEW bo‘lsa 6-bo‘lim"; }
```

Kunlik ish ketayotgan bo‘lsa — 4.3 `STOP` beradi; keyinroq 1-bo‘limdan qaytadan.

## 5. Keyingi holat: sog‘lik, yangi dump, read-back, preflight

```bash
go && { [ "$(docker inspect -f '{{.Config.Image}}' "$($C ps -q backup)")" = "$NEW" ] || stop "backup NEW image’da emas"; }
go && { sleep 150; $C logs --since 5m backup | grep -q 'backup loop started' || stop "backup loop boshlanmadi"; }
go && { health || stop "backup sog‘ligi (keyin)"; }
# Yangi image bilan yozish yo‘li: deploy 5-qadamidagi bilan bir xil dump (teglar dump,pre-deploy,<reason>; 30 kun).
go && { OUT=$(bash /opt/ggpin/backup/pre-deploy.sh --project ggpin --reason "backup-image-switch-$TS" 2>&1) || stop "yangi image bilan dump bo‘lmadi"
  printf '%s\n' "$OUT" | tail -n 2; }
go && { SNAP=$(printf '%s\n' "$OUT" | sed -n 's/.*restic snapshot \([0-9a-f]\{8\}\).*/\1/p' | tail -n 1); [ -n "$SNAP" ] || stop "snapshot id topilmadi"; }
go && { readback "$SNAP" || stop "read-back (keyin) o‘tmadi"; }
leftover || stop "readback volume qoldi"
go && { flock -u 9; exec 9>&-; LOCKED=0; echo "qulf bo‘shatildi"
  bash /opt/ggpin/vps/preflight.sh --expect-running > "/root/preflight-$TS.txt" 2>&1
  if grep 'FAIL' "/root/preflight-$TS.txt" | grep -qiE 'backup'; then echo "STOP: preflight’da backup FAIL qoldi"; else echo "5-bo‘lim OK"; fi; }
```

Kutilgan: hammasi OK, preflight’da backup/backup-init/backup-restore FAIL’lari yo‘q (qolganlari — 7-bo‘lim). Ertasi kuni `dump`, `base`,
`redis` `*.ok.json` yangilangan, Healthchecks.io `backup` yashil; yakshanbadan keyin `repo.ok.json` ham.

## 6. Qaytish (eski lokal image)

5-bo‘limdagi biror tekshiruv o‘tmasa yoki keyingi kechada backup xato bersa. Har holda (STOP’dan keyin ham, yangi shell’da ham) avval
1-bo‘limning **birinchi** blokini qayta yurgizing (o‘zgaruvchilar, `stop`/`go`/`kv`, qulf) va 3-bo‘limdagi `health`/`readback`/`leftover`
funksiyalarini (faqat `() { … }` ta’riflarini) qayta kiriting. Qaytish ham faqat `BACKUP_IMAGE` qatorini
almashtiradi; `.before-backup-image-*` nusxasi faqat dalil (OLD qiymati qayerdan olingani) — uning ustidan `cp` qilinmaydi.

```bash
ls -lt /etc/ggpin/compose.env.before-backup-image-* 2>/dev/null   # eng yangisi tepada
# Odatda eng yangisi. Boshqasi kerak bo‘lsa, shu blokdan OLDIN: P=/etc/ggpin/compose.env.before-backup-image-<TS>
P=${P:-$(ls -t /etc/ggpin/compose.env.before-backup-image-* 2>/dev/null | head -n 1)}; [ -n "$P" ] && [ -f "$P" ] || stop "dalil nusxasi topilmadi"
go && { TS=${P##*before-backup-image-}; OLD=$(kv BACKUP_IMAGE "$P"); printf 'TS=%s OLD=%s hozir=%s\n' "$TS" "$OLD" "$(kv BACKUP_IMAGE "$E")"
  docker image inspect "$OLD" >/dev/null 2>&1 || stop "eski image $OLD yo‘q"; }
go && { GGPIN_REF="$OLD" awk 'index($0, "BACKUP_IMAGE=") == 1 { print "BACKUP_IMAGE=" ENVIRON["GGPIN_REF"]; next } { print }' "$E" \
  | install -m 0600 -o root -g root /dev/stdin "$E.new" || stop "yangi fayl yozilmadi"; }
# Kunlik ish tekshiruvi zanjir ichida. Ataylab: backup konteyneri ishlamasa (exec xato) ham qaytish davom etadi — ishlamay
# qolgan backup aynan qaytishning sababi bo‘lishi mumkin; ishlab tursa va kunlik ish ketayotgan bo‘lsa, to‘xtaydi.
{ [ "$OK" = 1 ] && [ "$LOCKED" = 1 ] && J=$(jobs_now 2>/dev/null || true) && [ -z "$J" ] \
  && [ "$(grep -c '^BACKUP_IMAGE=' "$E.new")" = 1 ] \
  && [ "$(diff "$E" "$E.new" | grep -c '^[<>]')" = 2 ] \
  && [ "$(diff "$E" "$E.new" | grep '^>')" = "> BACKUP_IMAGE=$OLD" ] \
  && env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root docker compose -p $G --profile '*' --env-file "$E.new" config -q \
  && mv -f "$E.new" "$E" \
  && $C up -d --no-deps backup-init backup \
  && echo "qaytish OK"; } \
|| { rm -f "$E.new"; stop "qaytish bajarilmadi. compose.env da hozir: $(kv BACKUP_IMAGE "$E")"; }
go && { sleep 150; health || stop "backup sog‘ligi (qaytishdan keyin)"; flock -u 9; exec 9>&-; LOCKED=0; echo "qulf bo‘shatildi"; }
```

Preflight’dagi backup FAIL’lari qaytadi (kutilgan) — sababini yuboring. Restic repo, parollar va volume’lar o‘zgarmagani uchun qaytish
ma’lumotga tegmaydi.

**7 kun** (bitta yakshanba check’i bilan) muammosiz o‘tguncha `ggpin-backup:27001b3` tegini **o‘chirmang** va `docker image prune -a`
qilmang. Keyin: `rm -f /etc/ggpin/compose.env.before-backup-image-*` va `docker image rm ggpin-backup:27001b3`.

Keyingi release’larda: `deploy/backup` ning `Dockerfile`/`bin`/`sql` i o‘zgarmasa `uz.ggpin.source-tree` bir xil qoladi va backup’ni
almashtirish shart emas. O‘zgarsa — shu runbook (1–6) yangi digest va yangi kutilgan qiymatlar bilan.

## 7. Qolgan preflight FAIL’lari (D-104 — ega qarori, bu runbook ularga tegmaydi)

NOPASSWD sudo, `permitrootlogin without-password`, 22/tcp bitta IP — SSH qarorlari (D-104, «SSH root kept»); o‘zgartirilmaydi.

**`/etc/ggpin` loose entry** (`preflight-access.sh`, SA L-4). Preflight `/etc/ggpin` ichida quyidagilarni FAIL qiladi: har qanday
symlink; `0400` ham, `0600` ham bo‘lmagan fayl; `0700` bo‘lmagan katalog; fayl/katalog/symlink bo‘lmagan narsa (socket, fifo). Xabarning
o‘zi `compose.env` ni ko‘rsatadi — u `0644` bo‘lib qolgan bo‘lishi mumkin (uni faqat root compose o‘qiydi). Taklif — avval ro‘yxat,
keyin faqat ro‘yxatdagini:

```bash
sudo find /etc/ggpin -xdev \( -type l -o \( -type f ! -perm 0400 ! -perm 0600 \) -o \( -type d ! -perm 0700 \) \
  -o ! \( -type f -o -type d -o -type l \) \) -printf '%M %u:%g %p\n'
# faqat compose.env chiqsa:
sudo chown root:root /etc/ggpin/compose.env && sudo chmod 0600 /etc/ggpin/compose.env
```

Boshqa narsa chiqsa, ko‘r-ko‘rona o‘zgartirmang: `secrets/*` fayllari ataylab o‘z konteyner uid’iga tegishli `0400` (RESTORE.md
«Wiring», preflight-runtime) — **egasini o‘zgartirmang**, faqat rejim; katalog — `sudo chmod 0700 <katalog>`; symlink yoki
`compose.env.new.*`/`*.before-deploy` qoldig‘i — o‘chirishdan oldin ro‘yxatni yuboring. Keyin preflight qayta: shu bo‘limning FAIL’i
yo‘qolishi kerak.
