# Ta’minotchi kalitlari uchun seal kaliti (`supplier_seal_key`): yaratish, yoqish, almashtirish

> Kim bajaradi: **ega**. Qaror: D-120. Umumiy qoidalar: [SECRETS.md](SECRETS.md) 0-bo‘lim (clipboard, terminal yozuvi).
> Panel orqali BuyPin kalitini qo‘shish: [SECRETS-BUYPIN.md](SECRETS-BUYPIN.md) 7-bo‘lim.

## 1. Nima va qayerda

- Admin panelda kiritilgan ta’minotchi kaliti brauzerda **ochiq kalitga** muhrlanadi va DB’ga faqat muhrlangan holda yoziladi. Uni
  ochadigan **yopiq kalit** — shu fayl: `/etc/ggpin/secrets/supplier_seal_key`, egasi `10003:10003`, `0400`. Uni faqat `worker`
  konteyneri ko‘radi; `api` va `bankfeed` uning nomini (`SUPPLIER_SEAL_KEY_FILE`) ko‘rsa boot’da to‘xtaydi.
- Ochiq kalit sir emas: u kodga yoziladi (`packages/shared/src/suppliers/seal-public-key.ts`) va admin panel bundle’iga kiradi.
  Chatga faqat **ochiq kalit bloki** va uning **sha256** i beriladi. Yopiq kalit hech qachon chatga, ekranga, buyruq qatoriga
  yoki zaxira nusxaga tushmaydi.
- **Oflayn nusxa saqlanmaydi** (ega qarori Q3). Yopiq kalit yo‘qolsa panel kalitlari ochilmaydi va o‘yin sotuvi to‘xtaydi; yangi
  juftlik yaratiladi (5-bo‘lim) va kalitlar BuyPin kabinetidan qayta kiritiladi.
- **Seal kaliti worker’ni hech qachon to‘xtatmaydi** (D-120). Fayl yo‘q, o‘qilmaydi, P-256 emas yoki kodga yozilgan ochiq kalitga
  (`fingerprint`) mos emas — worker ishlayveradi: faqat panel kalitlari ishlatilmaydi (tekshiruv `DECRYPT_FAILED`, BuyPin
  `supplierAdapterDown` sababi `KEY_INVALID`, egaga alert). Stars, Premium va TON to‘lovlari bunga bog‘liq emas.
- Ochiq kalit kodda `null` ekan, funksiya o‘chiq: panel kalit muhrlamaydi, worker `buypin_api_key` faylidan foydalanadi.

Hamma blok **bitta** shell sessiyasida. Avval [SECRETS-BUYPIN.md](SECRETS-BUYPIN.md) 1-bo‘limidagi `C`, `E`, `setv` ni e’lon qiling,
keyin quyidagini. Nomlar noyob (`SEAL_*`): BuyPin runbook’ining `BP_*` yo‘llari bilan adashmaydi. Har `mv` va `shred` oldida yo‘l yana
literal tekshiriladi, shuning uchun noto‘g‘ri o‘zgaruvchi boshqa sirni o‘chira olmaydi.

```bash
SEAL_NEXT=/etc/ggpin/secrets/.supplier_seal_key.next
SEAL_LIVE=/etc/ggpin/secrets/supplier_seal_key
seal_paths_ok() {
  [ "$SEAL_NEXT" = /etc/ggpin/secrets/.supplier_seal_key.next ] && [ "$SEAL_LIVE" = /etc/ggpin/secrets/supplier_seal_key ] \
    || { echo "STOP: SEAL_NEXT/SEAL_LIVE noto‘g‘ri — shu blokni qayta bajaring" >&2; return 1; }
}
# Fayldagi kalitning fingerprint’i kodga yozilganiga (seal-public-key.ts) tengmi: seal_print_ok <fayl> <fingerprint>.
seal_print_ok() {
  printf '%s' "$2" | grep -qxE '[0-9a-f]{64}' || { echo "STOP: fingerprint 64 ta hex emas" >&2; return 1; }
  [ "$(sudo openssl pkey -in "$1" -pubout -outform DER | sha256sum | cut -d' ' -f1)" = "$2" ] \
    || { echo "STOP: $1 kodga yozilgan ochiq kalitga mos emas" >&2; return 1; }
}
```

## 2. Juftlikni yaratish (relizdan oldin; ishlayotgan tizimga tegmaydi)

Yopiq kalit vaqtinchalik `.next` faylga yoziladi va reliz chiqquncha o‘sha yerda turadi. Ekranga faqat ochiq kalit va sha256 chiqadi:

```bash
seal_paths_ok && sudo bash -c 'set -eu; umask 077; n=/etc/ggpin/secrets/.supplier_seal_key.next
  [ ! -e "$n" ] || { echo "STOP: $n bor — eski urinishni tekshiring (5-bo‘lim)" >&2; exit 1; }
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$n"
  chown 10003:10003 "$n"; chmod 0400 "$n"
  openssl pkey -in "$n" -pubout
  openssl pkey -in "$n" -pubout -outform DER | sha256sum'
sudo stat -c '%n %a %u:%g' "$SEAL_NEXT"      # 400 10003:10003
```

Chatga **faqat** chiqqan `-----BEGIN PUBLIC KEY-----` … `-----END PUBLIC KEY-----` blokini va sha256 qatorini bering. Agent
ochiq kalitni `seal-public-key.ts` ga yozadi; test kodga yozilgan `fingerprint` shu sha256 ga tengligini tekshiradi, `kid` — uning
birinchi 16 belgisi. Bu o‘zgarish oddiy PR review’dan o‘tadi.

## 3. Reliz chiqqandan keyin yoqish

Panel va worker’ning kalit kodi (D-120 S3–S6) production’da bo‘lgandan keyingina. `PIN` — relizdagi `seal-public-key.ts` dagi
`fingerprint` (64 hex; chatda bergan sha256 bilan bir xil). Fayl faqat fingerprint avtomatik mos kelsa joyiga qo‘yiladi:

```bash
PIN=<seal-public-key.ts dagi fingerprint>
if ! seal_paths_ok; then :
elif ! sudo test -f "$SEAL_NEXT" || ! sudo test -s "$SEAL_NEXT"; then echo "STOP: $SEAL_NEXT yo‘q — 2-bo‘lim" >&2
elif sudo test -e "$SEAL_LIVE"; then echo "STOP: $SEAL_LIVE allaqachon bor — 5-bo‘lim" >&2
elif seal_print_ok "$SEAL_NEXT" "$PIN"; then
  sudo mv -T "$SEAL_NEXT" "$SEAL_LIVE" && setv compose.env SUPPLIER_SEAL_KEY_SOURCE "$SEAL_LIVE" \
    && $C up -d --force-recreate --no-deps worker && sleep 60 && $C ps worker
fi
sudo bash /opt/ggpin/vps/preflight.sh --expect-running
```

`(healthy)` va preflight’da seal qatorlari FAIL siz bo‘lishi kerak (preflight fayl rejimini, egasini va fingerprint’ni tekshiradi).
Seal kaliti bilan muammo worker’ni to‘xtatmaydi (1-bo‘lim), shuning uchun **`healthy` yetarli emas**: preflight FAIL bersa yoki panel
seal qatorida xato ko‘rsatsa — **orqaga:** `$E /etc/ggpin/compose.env SUPPLIER_SEAL_KEY_SOURCE --unset && $C up -d --force-recreate --no-deps worker`.

Keyin panelda BuyPin kaliti qo‘shiladi ([SECRETS-BUYPIN.md](SECRETS-BUYPIN.md) 7-bo‘lim).

## 4. Nimani kuzatish kerak

- Panel «Ta’minotchilar» sahifasida worker tekshiruvi `OK` va oxirgi 4 belgi kabinetdagi kalitnikiga teng.
- `DECRYPT_FAILED` — worker panel qatorini ocha olmadi. Sabablar: seal fayli yo‘q yoki buzuq, fayldagi kalit kodga yozilgan ochiq
  kalitga mos emas (`PIN`), yoki qator boshqa (eski) ochiq kalitga muhrlangan. O‘yin sotuvi to‘xtaydi, Stars/Premium ishlaydi.
  Tekshirish: `seal_paths_ok && seal_print_ok "$SEAL_LIVE" "$PIN"`. Fayl mos bo‘lsa — kalitni panelda qayta kiriting.

## 5. Yopiq kalitni almashtirish (yo‘qolgan yoki sizgan)

Worker bir vaqtda bitta seal kalitini biladi. Eski kalitga muhrlangan panel qatori yangi kalit bilan ochilmaydi, shuning uchun
**reliz va fayl almashtirish orasida o‘yin sotuvi to‘xtaydi** (worker fingerprint mos emasligini ko‘radi: `KEY_INVALID`), Stars/Premium
ishlaydi. Oraliqni bir necha daqiqaga qisqartirish uchun hammasini bitta o‘tirishda, kam yuklamali vaqtda bajaring. Tartib:

1. 2-bo‘lim: yangi juftlik `.next` ga (eski `.next` qolgan bo‘lsa avval
   `seal_paths_ok && sudo shred -u "$SEAL_NEXT"`). Hozirgi `SEAL_LIVE` ga tegilmaydi: shu paytgacha sotuv davom etadi.
2. Agent yangi ochiq kalitni kodga yozadi, PR, reliz tayyorlanadi (hali deploy qilinmaydi). Shu oraliqda panelda kalit qo‘shmang.
3. Bitta o‘tirishda: reliz deploy → darhol fayl almashtiriladi (yangi `PIN` bilan avtomatik solishtiriladi) → worker qayta yaratiladi:

   ```bash
   PIN=<yangi seal-public-key.ts dagi fingerprint>
   seal_paths_ok && seal_print_ok "$SEAL_NEXT" "$PIN" \
     && sudo shred -u "$SEAL_LIVE" && sudo mv -T "$SEAL_NEXT" "$SEAL_LIVE" \
     && $C up -d --force-recreate --no-deps worker && sleep 60 && $C ps worker
   sudo bash /opt/ggpin/vps/preflight.sh --expect-running
   ```

4. Panelda BuyPin kaliti qayta qo‘shiladi va `OK` kutiladi — shu bilan o‘yin sotuvi qaytadi.

**Yopiq kalit sizgan bo‘lsa** — birinchi ish BuyPin kabinetida kalitni bekor qilish (sizgan seal kaliti bilan DB’dagi konvertlar
ochiladi), keyin shu bo‘lim va BuyPin kabinetidan yangi kalit. **Yopiq kalit yo‘qolgan bo‘lsa** — o‘yin sotuvi allaqachon to‘xtagan;
3-qadamda `shred` o‘rniga eski fayl yo‘qligini tasdiqlang (`sudo test -e "$SEAL_LIVE"` — yo‘q) va faqat `mv` qiling.
