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
  `Authorization: Bearer` sarlavhasida yuboradi, logga yozmaydi.

## 2. Placeholder (12-qadam, S5 gacha)

Compose bu faylni har doim mount qiladi: fayl bo‘lmasa `up` (va `--dry-run`) yiqiladi. Shuning uchun README-2 12-qadam va SECRETS.md
1-buyruq uni boshqa worker kalitlari bilan birga tasodifiy qiymat bilan yaratadi:

```bash
openssl rand -base64 32 | sudo install -m 0400 -o 10003 -g 10003 /dev/stdin /etc/ggpin/secrets/ton_witness_api_key
```

Placeholder bilan dry-run worker ishlaydi (kalit faqat `FULFILLMENT_DRY_RUN=false` bo‘lganda o‘qiladi). Jonli rejimdan oldin u 3-bo‘limdagi
haqiqiy kalit bilan almashtiriladi.

## 3. Haqiqiy kalitni yozish

Kalit TON Console’dan to‘g‘ridan-to‘g‘ri yashirin so‘rovga joylanadi (clipboard qoidasi — SECRETS.md 0-bo‘lim 6-band). U ekranga,
buyruq qatoriga (argv), shell tarixiga chiqmaydi: `read -s` bash ichida o‘qiydi, `printf` bash’ning o‘z buyrug‘i (alohida jarayon
emas), `install` qiymatni stdin’dan oladi. Ikki marta so‘raladi; bo‘sh yoki bo‘shliq/boshqaruv belgili qiymat rad etiladi:

```bash
sudo bash -c 'set -u; umask 077; d=/etc/ggpin/secrets; t="$d/.ton_witness_api_key.new"
  IFS= read -rsp "tonapi kaliti: " k; echo >&2; IFS= read -rsp "yana bir marta: " k2; echo >&2
  case "$k" in ""|*[![:graph:]]*) echo "STOP: bo‘sh yoki ruxsat etilmagan belgi" >&2; exit 1 ;; esac
  [ "$k" = "$k2" ] || { echo "STOP: ikki kiritish mos emas" >&2; exit 1; }
  printf "%s\n" "$k" | install -m 0400 -o 10003 -g 10003 /dev/stdin "$t" && mv -f "$t" "$d/ton_witness_api_key"
  rc=$?; unset k k2; rm -f "$t"; exit $rc'
sudo stat -c '%n %a %u:%g %s' /etc/ggpin/secrets/ton_witness_api_key      # 400 10003:10003, hajm > 1 (qiymat chiqmaydi)
sudo grep -c '^TON_WITNESS_ENDPOINT=' /etc/ggpin/worker.env                 # 1 (nomi bor; qiymatni ko‘rish shart emas)
$C up -d --force-recreate --no-deps worker   # C — SECRETS.md boshidagi o‘zgaruvchi; /etc/<project>/restore-quarantine bo‘lsa — to‘xtang
sudo bash /opt/ggpin/vps/preflight.sh --expect-running                     # SUMMARY fail=0
```

- Boot faqat fayl o‘qiladi, bo‘sh emas va 0600 dan keng emasligini tekshiradi (jonli rejimda). **Noto‘g‘ri kalit boot’da
  ko‘rinmaydi**: tonapi 200 dan boshqa javob qaytarsa, worker buni zanjir manbasi xatosi deb oladi (`tonapi-witness.ts`) va `EXPIRED` isbotlanmaydi —
  o‘tkazma qayta yuborilmaydi ham, qaytarilmaydi ham (D-60 (2), xavfsiz tomon). Shuning uchun kalit ikki marta so‘raladi.
- `cat`, `echo`, `nano` bilan kalitni ko‘rish yoki yozish — **yo‘q** (SECRETS.md 0-bo‘lim 1-band).

## 4. Almashtirish (rotation)

Qachon: kalit sizgan deb gumon bo‘lsa, sherik chiqqanda (SECRETS.md 4-bo‘lim «Sherik chiqqanda»), TON Console akkaunti o‘zgarganda.

1. TON Console’da **yangi** kalit chiqariladi (eskisi hali ishlaydi).
2. 3-bo‘limdagi buyruq bilan yangi kalit yoziladi, worker qayta yaratiladi, `preflight.sh --expect-running` → `fail=0`.
3. Shundan keyin TON Console’da **eski** kalit o‘chiriladi (revoke).
4. Ega jurnaliga: kim, qachon, nega. SECRETS.md 5-bo‘limdagi oflayn to‘plam yangilanadi.

Worker’ni oldindan to‘xtatish shart emas: kalit faqat zanjirni o‘qish uchun (pul yubormaydi), `--force-recreate` oddiy to‘xtash
(`stop_grace_period`) bilan ishlaydi.

## 5. Oflayn zaxira

Shart emas: yo‘qolsa — TON Console’da yangi kalit (4-bo‘lim). Kalit `/etc/ggpin/secrets` ichida bo‘lgani uchun SECRETS.md 5-bo‘limdagi
to‘plamga baribir tushadi; u chiqarilgan token, shuning uchun manifest invariantiga mos (sha256 uni ochmaydi).
