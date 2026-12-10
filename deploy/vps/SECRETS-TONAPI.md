# tonapi kaliti (`ton_witness_api_key`): yozish va almashtirish

> Kim bajaradi: **ega**. Qachon: README-2 12-qadamdagi placeholder’dan keyin, worker’da `FULFILLMENT_DRY_RUN=false` qilishdan **oldin**.
> Qaror: D-60 (2) — mainnet’dagi jonli worker ikkinchi, mustaqil zanjir manbasisiz (tonapi) boot qilmaydi. Umumiy qoidalar: [SECRETS.md](SECRETS.md) 0-bo‘lim.

## 1. Nima va qayerda

- Fayl `/etc/ggpin/secrets/ton_witness_api_key`, egasi `10003:10003`, `0400`; faqat `worker` konteyneri o‘qiydi
  (`deploy/compose.prod.yml`: `TON_WITNESS_API_KEY_FILE=/run/secrets/ton_witness_api_key`). `bankfeed` va `api` uni ko‘rmaydi, nomini
  ham rad etadi (`WORKER_ONLY_SECRETS`, `preflight.sh`).
- Juftligi — `worker.env` dagi `TON_WITNESS_ENDPOINT` (mainnet: `https://tonapi.io`, testnet: `https://testnet.tonapi.io`; `TON_NETWORK`
  bilan mos bo‘lishi shart). Ikkalasi birga yoki hech biri: bittasi bo‘lsa worker boot’da rad etadi.
- Kalit — TON Console’da (tonapi kabineti) chiqarilgan token, bizning tasodifiy kalitimiz emas. Worker uni faqat
  `Authorization: Bearer` sarlavhasida yuboradi, logga yozmaydi. U boshqa worker siri (`wallet_enc_key`, `fragment_session_enc_key`,
  `TON_API_KEY`, `RESELLER_STARS_API_KEY`) bilan bir xil bo‘lsa,
  jonli worker ham, `ton:witness-check` ham rad etadi (SA S-3: noto‘g‘ri faylga ko‘chirilgan kalit uchinchi tomonga ketmasin).

## 2. Placeholder (12-qadam, S5 gacha)

Compose bu faylni har doim mount qiladi: fayl bo‘lmasa `up` (va `--dry-run`) yiqiladi. Shuning uchun README-2 12-qadam va SECRETS.md
1-buyruq uni **faqat fayl yo‘q bo‘lsa** placeholder bilan yaratadi (SA L-1: qayta ishga tushirilgan buyruq haqiqiy kalitni ustidan
yozmaydi). Tekshiruv va yozuv bitta root jarayonida (`mk`, SA S-1): sudo autentifikatsiyasi yiqilsa hech narsa yozilmaydi; bo‘sh fayl
«bor» deb hisoblanmaydi, lekin qayta yaratilmaydi ham — `bo‘sh, qo‘lda tekshiring: …` chiqadi:

```bash
printf 'change-me-%s\n' "$(openssl rand -hex 16)" | mk ton_witness_api_key 10003   # mk — SECRETS.md 1-buyruqdagi funksiya
```

Placeholder bilan dry-run worker ishlaydi (kalit faqat `FULFILLMENT_DRY_RUN=false` bo‘lganda o‘qiladi). Jonli worker esa `change-me*` yoki
`<...>` qiymatni boot’da rad etadi (`TON_WITNESS_API_KEY_FILE: the key is a placeholder`), shuning uchun almashtirish unutilsa worker
jonli rejimga o‘tmaydi.

**Fayl shu o‘zgarishdan (2026-12-08) oldin yaratilgan bo‘lsa** — unda eski runbook’ning **tasodifiy base64** placeholder’i turibdi, uni
worker taniy olmaydi — 3-bo‘limni jonli rejimni kutmasdan **hozir** bajaring. Jonli fayldagi kalitni faqat **tekshirish** (diagnostika:
`mv` yo‘q, hech narsa o‘zgarmaydi; `$K` — SECRETS.md boshidan). Keytool o‘z Docker secret’ini o‘qiydi, shuning uchun `source=secret`:

```bash
$K run --rm --no-deps --name ggpin-keytool worker node dist/cli/ton-witness-check.js; echo "exit=$?"
```

Eski base64 placeholder `key=[HTTP 401, KEY_REFUSED] source=secret RESULT=FAILED` (exit 1) beradi, `change-me-*` esa exit 2
(`the key is a placeholder`) — ikkalasida ham 3-bo‘lim. `RESULT=PASSED` — jonli faylda allaqachon ishlaydigan kalit bor.

## 3. Haqiqiy kalitni yozish

Kalit TON Console’dan to‘g‘ridan-to‘g‘ri yashirin so‘rovga joylanadi (clipboard qoidasi — SECRETS.md 0-bo‘lim 6-band). U ekranga,
buyruq qatoriga (argv), shell tarixiga chiqmaydi: `read -s` bash ichida o‘qiydi, `printf` bash’ning o‘z buyrug‘i (alohida jarayon
emas), `install` qiymatni stdin’dan oladi. Tartib: **3a** yangi kalit **staged** faylga → **3b** staged kalit tekshiriladi va faqat
`RESULT=PASSED` + `source=staged` (exit 0) bo‘lsa jonli fayl o‘rniga qo‘yiladi. Jonli kalit tekshiruvdan o‘tmagan qiymat bilan hech
qachon almashtirilmaydi. Tonapi kaliti uchun SECRETS.md 4.0 **ishlatilmaydi** — faqat shu bo‘lim. `$K` va `$C` — SECRETS.md boshidagi
o‘zgaruvchilar; quyidagi bloklar **bitta** shell sessiyasida, ketma-ket bajariladi (`W`, `wcheck` keyingi bloklarda kerak):

```bash
if sudo bash -c 'f=0
  grep -rEin "^[^#]*(log_input|log_output)" /etc/sudoers /etc/sudoers.d/ && f=1
  sudo -V | grep -iE "log (user.s input|the output)" && f=1
  grep -rnE "^[^#]*pam_tty_audit" /etc/pam.d && f=1
  [ "$f" = 0 ] || { echo "STOP: kiritish logi yoqilgan (sudo I/O log yoki pam_tty_audit) — DAVOM ETMANG" >&2; exit 1; }'
then
  W=/etc/ggpin/secrets
  # Bir faylni (host yo‘li) keytool konteynerida tekshiradi: faqat o‘qish uchun /run/ggpin-witness/key ga mount.
  wcheck() { sudo test -s "$1" && $K run --rm --no-deps --name ggpin-keytool -v "$1:/run/ggpin-witness/key:ro" \
    -e TON_WITNESS_API_KEY_FILE=/run/ggpin-witness/key worker node dist/cli/ton-witness-check.js; }
  echo "log tekshiruvi: OK"
fi
```

`log tekshiruvi: OK` chiqmasa — **davom etmang** (SA I-8, L-1): `sudo` ning I/O logi (`log_input`/`log_output`, registrdan qat’i nazar)
yoki `pam_tty_audit` yashirin so‘rovni ham yozib qo‘yadi. Topilgan qatorni olib tashlang va blokni qaytadan bajaring; shu holda `W` va
`wcheck` aniqlanmaydi, 3a ham ishlamaydi. (`sudo -V` qidiruvi faqat yoqilgan bayroq matnini ushlaydi, I/O log papkasi nomini emas.)

`ton:witness-check` (SA L-3) tonapi’ga ikkita so‘rov (masterchain head) yuboradi va faqat HTTP status va natijalarni chiqaradi (kalit
ham, javob tanasi ham, yo‘l ham chiqmaydi):

1. **Negative control (CR M2, SA F-1)** — kalit uzunligi va alifbosidagi tasodifiy token bilan (SA I-1). tonapi noto‘g‘ri Bearer’ga
   401/403 qaytarishi hujjatdan tasdiqlanmagan (kalitsiz so‘rov ham xizmat qilinishi mumkin), shuning uchun natija `KEY_REFUSED` bo‘lishi
   **shart**. Aks holda `RESULT=CONTROL_FAILED reason=…` va haqiqiy kalit yuborilmaydi ham:
   - `reason=served` (control `HTTP 200`): tonapi noto‘g‘ri kalitga ham javob beryapti — check ishonchsiz, D-60 (2) nazorati
     isbotlanmagan. **STOP, egaga xabar**, jonli rejimga o‘tilmaydi; kalitni qayta kiritish yordam bermaydi.
   - `reason=unavailable` (`RATE_LIMITED`, `NETWORK`, `TIMEOUT`, `HTTP_ERROR`): hech narsa isbotlanmadi — **keyinroq 3a dan qaytadan**
     (3b staged faylni o‘chirgan).
2. Shundan keyingina haqiqiy kalit bilan; `PASSED` bo‘lishi shart.

Chiqish bitta qator: `control=[HTTP 401, KEY_REFUSED] key=[HTTP 200, PASSED] source=staged RESULT=PASSED`. `source` — kalit qaysi
**mount**dan o‘qilgan (yo‘lsiz): `staged` — tekshiruv mount’i `/run/ggpin-witness/` (3b u yerga faqat 3a faylini qo‘yadi), `secret` —
worker’ning Docker secret’i (jonli fayl, §2 diagnostikasi). U host faylini emas, mount’ni bildiradi. Exit 0 faqat `RESULT=PASSED`; boshqa natijalar (`KEY_REFUSED`,
`RATE_LIMITED`, `HTTP_ERROR`, `BAD_ANSWER`, `NETWORK`, `TIMEOUT`, `CONTROL_FAILED`) exit 1; env yoki kalit fayli rad etilsa (placeholder,
proxy/TLS sozlamasi yoki flag’i, boshqa worker siri bilan bir xil, ruxsat etilmagan yo‘l) exit 2. Negative control CLI ichida, chunki
alohida qadam bo‘lsa uning natijasi shell holatiga (`NEG_OK`) bog‘liq bo‘lib, o‘tkazib yuborilishi yoki yo‘qolishi mumkin edi. Faqat ega,
faqat VPS’da ishga tushiradi.

**3a — staged faylga yozish.** Tekshiruv (SA L-2, `LC_ALL=C`, worker boot’dagi bilan bir xil): faqat `[A-Za-z0-9_.=+/-]` belgilari,
uzunligi kamida 32; `<...>` va `change-me*` rad etiladi; ikki kiritish teng bo‘lishi shart. Kalit faqat
`$W/.ton_witness_api_key.next` ga (`0400`, `10003:10003`) yoziladi; xato, Ctrl-C yoki TERM’da u `trap` bilan o‘chiriladi. Faqat
`staged: OK` chiqsa 3b ga o‘ting:

```bash
[ -n "${W:-}" ] || echo "STOP: avval 3-bo‘lim boshidagi blok («log tekshiruvi: OK»)" >&2
[ -n "${W:-}" ] && sudo bash -c 'set -u; export LC_ALL=C; umask 077; n=/etc/ggpin/secrets/.ton_witness_api_key.next; ok=0
  trap "[ \$ok = 1 ] || [ -d \"\$n\" ] || rm -f \"\$n\"" EXIT; trap "exit 130" INT TERM
  [ ! -d "$n" ] || { echo "STOP: $n papka — qo‘lda tekshiring" >&2; exit 1; }
  IFS= read -rsp "tonapi kaliti: " k; echo >&2; IFS= read -rsp "yana bir marta: " k2; echo >&2
  case "$k" in ""|*[!A-Za-z0-9_.=+/-]*|"<"*">"|[Cc][Hh][Aa][Nn][Gg][Ee]-[Mm][Ee]*)
    echo "STOP: bo‘sh, placeholder yoki ruxsat etilmagan belgi" >&2; exit 1 ;; esac
  [ "${#k}" -ge 32 ] || { echo "STOP: kalit 32 belgidan qisqa" >&2; exit 1; }
  [ "$k" = "$k2" ] || { echo "STOP: ikki kiritish mos emas" >&2; exit 1; }
  rm -f "$n"; printf "%s\n" "$k" | install -m 0400 -o 10003 -g 10003 /dev/stdin "$n" && ok=1
  unset k k2; [ "$ok" = 1 ]' && echo "staged: OK"
```

**3b — staged kalitni isbotlash, keyin almashtirish.** Shart buyruqning o‘zida: `mv` va worker’ni qayta yaratish faqat `wcheck` exit 0
**va** chiqishda `source=staged RESULT=PASSED` bo‘lsa, `&&` zanjiri bilan. Aks holda staged fayl o‘chiriladi, jonli kalit va ishlayotgan
worker o‘zgarmaydi (`/etc/<project>/restore-quarantine` bo‘lsa — to‘xtang):

```bash
N="$W/.ton_witness_api_key.next"
if ! sudo test -s "$N"; then echo "STOP: staged fayl yo‘q — 3a dan boshlang" >&2
else out=$(wcheck "$N" 2>&1); rc=$?; printf '%s\n' "$out"
  if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -q 'source=staged RESULT=PASSED'; then sudo mv -f "$N" "$W/ton_witness_api_key" \
    && $C up -d --force-recreate --no-deps worker && sudo bash /opt/ggpin/vps/preflight.sh --expect-running   # SUMMARY fail=0
  else sudo rm -f "$N"; echo "STOP: RESULT=PASSED/source=staged emas — staged fayl o‘chirildi, jonli kalit o‘zgarmadi" >&2; fi
fi
sudo stat -c '%n %a %u:%g %s' "$W/ton_witness_api_key"      # 400 10003:10003, hajm > 32 (qiymat chiqmaydi)
```

- `CONTROL_FAILED reason=served` — STOP, egaga xabar; `reason=unavailable` — keyinroq 3a dan qaytadan. `key=[… KEY_REFUSED]`
  (control o‘tgan, kalit rad etilgan) — kalit noto‘g‘ri yoki revoke qilingan: 3a qaytadan.
- Boot (jonli rejimda) fayl o‘qilishini, 0600 dan keng emasligini, kalit shaklini (placeholder emas, allowlist, ≥ 32) va boshqa worker
  sirlaridan (`WALLET_ENC_KEY`, Fragment kaliti, `TON_API_KEY`, `RESELLER_STARS_API_KEY`) farqini tekshiradi. **Shakli to‘g‘ri, lekin
  noto‘g‘ri kalit boot’da ko‘rinmaydi**: tonapi 200 dan boshqa javob qaytarsa, worker buni zanjir manbasi xatosi deb oladi
  (`tonapi-witness.ts`) va `EXPIRED` isbotlanmaydi — o‘tkazma qayta yuborilmaydi ham, qaytarilmaydi ham (D-60 (2), xavfsiz tomon).
  Noto‘g‘ri kalitni ushlash har yugurishdagi negative control bilan tasdiqlanadi; shuning uchun 3b majburiy.
- Qolib ketgan `.ton_witness_api_key.*` faylini `preflight.sh` FAIL deb ko‘rsatadi (SA F-2).
- `preflight.sh` jonli fayldagi kalitni xuddi boot kabi tekshiradi (`preflight-witness.sh`, SA L-1). Worker faqat `worker.env` dagi
  har bir izohsiz `FULFILLMENT_DRY_RUN` qatori aynan `FULFILLMENT_DRY_RUN=true` bo‘lsa dry-run hisoblanadi; boshqa har qanday holat
  (`false`, yo‘q, bo‘sh, `export …`, `… = …`, `${…}`) — jonli qoida. Jonli qoidada placeholder (`change-me*`, `<...>`), bo‘sh, yo‘q,
  ruxsat etilmagan bayt (NUL, UTF-8 ham) yoki 32 dan qisqa — **FAIL** (qiymat chiqmaydi, `bash -x` da ham). Dry-run’da placeholder —
  PASS, lekin «jonli rejimdan oldin almashtiring» deb yoziladi. Regressiya testi (CI’da ham): `bash deploy/vps/preflight-witness-test.sh`
  (tarmoqsiz, `SUMMARY fail=0`). Preflight faqat **shaklni** ko‘radi; kalit ishlashini faqat 3b isbotlaydi.
- `cat`, `echo`, `nano` bilan kalitni ko‘rish yoki yozish — **yo‘q** (SECRETS.md 0-bo‘lim 1-band).

## 4. Almashtirish (rotation)

Qachon: kalit sizgan deb gumon bo‘lsa, sherik chiqqanda (SECRETS.md 4-bo‘lim «Sherik chiqqanda»), TON Console akkaunti o‘zgarganda.

1. TON Console’da **yangi** kalit chiqariladi (eskisi hali ishlaydi).
2. 3a (staged) → 3b: `source=staged RESULT=PASSED` bo‘lsa staged kalit jonli faylga, worker qayta yaratiladi, `preflight.sh` → `fail=0`.
3. **Faqat 3b `RESULT=PASSED` bo‘lib, worker qayta yaratilgandan keyin** TON Console’da **eski** kalit o‘chiriladi (revoke). PASSED
   bo‘lmasa eskisi revoke qilinmaydi: jonli fayl ham, ishlayotgan worker ham eski kalitda qoladi.
4. Ega jurnaliga: kim, qachon, nega. SECRETS.md 5-bo‘limdagi oflayn to‘plam yangilanadi.

Worker’ni oldindan to‘xtatish shart emas: kalit faqat zanjirni o‘qish uchun (pul yubormaydi), `--force-recreate` oddiy to‘xtash
(`stop_grace_period`) bilan ishlaydi.

## 5. Oflayn zaxira

Shart emas: yo‘qolsa — TON Console’da yangi kalit (4-bo‘lim). Kalit `/etc/ggpin/secrets` ichida bo‘lgani uchun SECRETS.md 5-bo‘limdagi
to‘plamga baribir tushadi; u chiqarilgan token, shuning uchun manifest invariantiga mos (sha256 uni ochmaydi). `.ton_witness_api_key.next`
faqat 3-bo‘lim davomida bor; qolib ketgan bo‘lsa (preflight FAIL) — `sudo rm -f` va 3-bo‘lim qaytadan.
