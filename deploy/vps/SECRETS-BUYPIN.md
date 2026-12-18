# BuyPin kaliti (`buypin_api_key`): yozish, yoqish, o‘chirish, almashtirish

> Kim bajaradi: **ega**. Qaror: D-108. Umumiy qoidalar: [SECRETS.md](SECRETS.md) 0-bo‘lim (clipboard, terminal yozuvi).
> Ta’minotchi haqida: [docs/suppliers/buypin.md](../../docs/suppliers/buypin.md).

## 1. Nima va qayerda

- Kalit do‘konning BuyPin balansini sarflay oladi. U chatga, buyruq qatoriga, shell tarixiga, logga tushmaydi.
- Fayl: `/etc/ggpin/secrets/buypin_api_key`, egasi `10003:10003`, `0400`. Uni faqat `worker` konteyneri ko‘radi.
- **Kalit hali yo‘q bo‘lsa ham do‘kon ishlaydi.** `compose.env` da `BUYPIN_API_KEY_SOURCE` yo‘q — worker’ga bo‘sh `/dev/null` ulanadi,
  `BUYPIN_MODE=off` da u ochilmaydi ham.
- **Tartib buzilsa do‘kon to‘xtaydi** (Stars va Premium ham shu worker’da). Ikki holat:
  - `BUYPIN_API_KEY_SOURCE` bor, fayl yo‘q — konteyner yaratilmaydi;
  - `BUYPIN_MODE` `off` emas, kalit yo‘q yoki yaroqsiz — worker boot’da to‘xtaydi.

  Shuning uchun yoqishda: avval fayl, keyin yo‘l, oxirida rejim. O‘chirishda teskarisi.

Hamma blok **bitta** shell sessiyasida. Avval:

```bash
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"
E="sudo bash /opt/ggpin/vps/env-set.sh"
K="$C -f /opt/ggpin/compose.prod.yml -f /opt/ggpin/vps/compose.keytool.yml"
N=/etc/ggpin/secrets/.buypin_api_key.next
L=/etc/ggpin/secrets/buypin_api_key
# Sir bo‘lmagan bitta sozlamani yozadi: setv <fayl> <NOM> <qiymat>. Yozilmasa xato qaytaradi va && zanjiri to‘xtaydi.
setv() {
  local rc=0
  { printf '%s=%s\n' "$2" "$3" | sudo install -m 0600 /dev/stdin /run/ggpin-setv && $E "/etc/ggpin/$1" "$2" --from-env-line /run/ggpin-setv; } || rc=1
  sudo rm -f /run/ggpin-setv
  [ "$rc" = 0 ] || echo "STOP: $2 yozilmadi" >&2
  return "$rc"
}
```

`sudo` kiritishni yozib qo‘ymasligini [SECRETS-TONAPI.md](SECRETS-TONAPI.md) 3-bo‘lim boshidagi blok bilan tekshiring (`log tekshiruvi: OK`).

## 2. Kalitni yozish (ekranda ko‘rinmaydi)

Kalit BuyPin kabinetidan to‘g‘ridan-to‘g‘ri yashirin so‘rovga ikki marta joylanadi. U avval vaqtinchalik faylga yoziladi:

```bash
sudo bash -c 'set -u; export LC_ALL=C; umask 077; n=/etc/ggpin/secrets/.buypin_api_key.next; ok=0
  trap "[ \$ok = 1 ] || [ -d \"\$n\" ] || rm -f \"\$n\"" EXIT; trap "exit 130" INT TERM
  for p in "$n" /etc/ggpin/secrets/buypin_api_key; do [ ! -d "$p" ] || { echo "STOP: $p papka — qo‘lda tekshiring" >&2; exit 1; }; done
  IFS= read -rsp "BuyPin kaliti: " k; echo >&2; IFS= read -rsp "yana bir marta: " k2; echo >&2
  case "$k" in ""|*[!\!-~]*|"<"*">"|[Cc][Hh][Aa][Nn][Gg][Ee]-[Mm][Ee]*)
    echo "STOP: bo‘sh, placeholder yoki ruxsat etilmagan belgi" >&2; exit 1 ;; esac
  { [ "${#k}" -ge 16 ] && [ "${#k}" -le 512 ]; } || { echo "STOP: kalit uzunligi 16..512 emas" >&2; exit 1; }
  [ "$k" = "$k2" ] || { echo "STOP: ikki kiritish mos emas" >&2; exit 1; }
  rm -f "$n"; printf "%s\n" "$k" | install -m 0400 -o 10003 -g 10003 /dev/stdin "$n" && ok=1
  unset k k2; [ "$ok" = 1 ]' && echo "staged: OK"
```

## 3. Kalitni tekshirish, keyin joyiga qo‘yish

Tekshiruv alohida bir martalik konteynerda: ishlayotgan worker’ga tegilmaydi, faqat o‘qish so‘rovlari ketadi, hech narsa sotib olinmaydi.
Taxminan yarim daqiqa. `ME HTTP 200` chiqmasa kalit joyiga qo‘yilmaydi. Fayl yo‘qligida konteyner ochilmaydi: Docker uning o‘rniga
papka yaratib qo‘yardi.

```bash
if ! sudo test -f "$N" || ! sudo test -s "$N"; then echo "STOP: vaqtinchalik fayl yo‘q — 2-bo‘limdan boshlang" >&2
elif sudo test -d "$L"; then echo "STOP: $L papka — qo‘lda tekshiring" >&2
else
  out=$($K run --rm --no-deps -T --name ggpin-keytool -v "$N:/run/ggpin-buypin/key:ro" \
    -e BUYPIN_API_KEY_FILE=/run/ggpin-buypin/key worker node dist/cli/buypin-record.js --out /tmp/buypin-record-check.json 2>&1)
  printf '%s\n' "$out" | grep '^buypin-record:'
  if printf '%s\n' "$out" | grep -qE '^buypin-record: ME +HTTP 200$'; then sudo mv -fT "$N" "$L" && echo "kalit joyida"
  else sudo rm -f "$N"; echo "STOP: kalit qabul qilinmadi, hech narsa o‘zgarmadi" >&2; fi
fi
sudo stat -c '%n %a %u:%g' "$L"      # 400 10003:10003
```

Birinchi marta yozilganda yo‘l ham qo‘shiladi (bu kalit emas, faqat fayl manzili). Fayl **bor** bo‘lgandagina:

```bash
sudo test -f "$L" && sudo test -s "$L" && setv compose.env BUYPIN_API_KEY_SOURCE "$L"
```

## 4. `readonly` rejimi (hech narsa sotilmaydi)

Tartib: **readonly → har o‘yin uchun nik tekshiruvi (4a) → live (5) → do‘kon orqali birinchi buyurtma (5a) → ORDER LIST uchun
recorder qayta (5b) → qolgan o‘yinlar.** Qadamning «kutiladi:» natijasi chiqmasa keyingisiga o‘tilmaydi.

```bash
setv worker.env BUYPIN_MODE readonly && $C up -d --force-recreate --no-deps worker
sleep 60; $C ps worker        # kutiladi: (healthy)
$C logs --tail 30 worker      # kutiladi: «Invalid environment» yo‘q
```

**Healthy bo‘lmasa darhol orqaga** (Stars/Premium to‘xtab turibdi): `setv worker.env BUYPIN_MODE off && $C up -d --force-recreate --no-deps worker`.

Kamida bir kun kuzating. Kutiladi: Telegram’da `supplierAdapterDown` yo‘q, balans va tarif alertlari to‘g‘ri;
`sudo bash /opt/ggpin/vps/preflight.sh --expect-running` — BuyPin qatorlarida FAIL yo‘q.

### 4a. Har o‘yin uchun nik tekshiruvi

Har o‘yin uchun **haqiqiy** o‘yinchi ID’si kerak (o‘zingizniki yoki tanishingizniki). Faqat o‘qish so‘rovlari ketadi, hech narsa
sotib olinmaydi. ID buyruq qatoriga yozilmaydi: shell tarixiga tushmasligi uchun so‘rab olinadi. Bitta yurish ~20 soniya.

| O‘yin (katalog)    | `--game` kaliti         | Zone ID |
| ------------------ | ----------------------- | ------- |
| PUBG Mobile        | `pubg-mobile-buykos-v2` | yo‘q    |
| Mobile Legends     | `mobile-legends-global` | **bor** |
| Free Fire          | `free-fire-cis-new`     | yo‘q    |
| Standoff 2         | `standoff2-buydon`      | yo‘q    |
| Magic Chess: Go Go | `magic-chess`           | **bor** |
| Honor of Kings     | `honor-of-kings`        | yo‘q    |
| Blood Strike       | `blood-strike`          | yo‘q    |
| Arena Breakout     | `arena-breakout`        | yo‘q    |
| Delta Force        | `delta-force`           | yo‘q    |

```bash
if ! sudo test -f "$L" || ! sudo test -s "$L"; then echo "STOP: kalit joyida emas — 3-bo‘lim" >&2
else
  read -rp "o‘yin kaliti: " G; read -rp "Player ID: " P; read -rp "Zone ID (bo‘lmasa Enter): " Z
  $K run --rm --no-deps -T --name ggpin-keytool -v "$L:/run/ggpin-buypin/key:ro" \
    -e BUYPIN_API_KEY_FILE=/run/ggpin-buypin/key worker node dist/cli/buypin-record.js \
    --out /tmp/buypin-record-check.json --game "$G" --player "$P" ${Z:+--zone "$Z"} 2>&1 | grep '^buypin-record:'
  unset P Z
fi
```

Kutiladi: `ME HTTP 200`, har ro‘yxatda `PRODUCTS <kalit> HTTP 200`, **`VALIDATE_PLAYER <kalit> HTTP 200`**, `ORDERS HTTP 200`,
oxirida `written (masked)`; `PRICES WITHOUT A CURRENCY` yo‘q. Nik ekranga chiqmaydi (yashiriladi): 200 — BuyPin o‘yinchini topdi.

- `VALIDATE_PLAYER … HTTP 422` — ID noto‘g‘ri yoki bu o‘yinda BuyPin tekshiruvi yo‘q. ID’ni o‘yinda qayta ko‘rib, yana bir marta
  urining; yana 422 bo‘lsa **shu o‘yin yoqilmaydi** (D-108 (5): niksiz sotilmaydi).
- `usage: buypin:record …` — kalit nomi xato yoki Zone ID kerak/ortiqcha (jadvalga qarang).
- `refused: the masked text still holds …` — qisqa ID yoki nik matnda tasodifan uchradi: boshqa o‘yinchi bilan urining.

## 5. `live` rejimi

Buyurtma yuborish kodi production’da bor. `live` ga faqat 4 va 4a dan keyin o‘tiladi. Qiymatlarni ega tasdiqlaydi:

| Sozlama (`worker.env`)              | Maʼnosi                                                                                                                                         | Boshida                       |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `BUYPIN_COST_SURCHARGE_BPS`         | BuyPin balansini to‘ldirish xarajati (USDT o‘tkazma komissiyasi), 100 = 1%, tannarxga qo‘shiladi. **Ustama emas**: marja — paket markup’i       | **0**                         |
| `BUYPIN_MIN_BALANCE_MICRO_USDT`     | BuyPin balansi shundan kam bo‘lsa o‘yinlar sotilmaydi (DOWN + alert); 1 USDT = `1000000`                                                        | **5 USDT**: `5000000`         |
| `SUPPLIER_MAX_PER_ORDER_MICRO_USDT` | bitta buyurtma tannarxi chegarasi (kodda standart: 200 USDT). Faqat USDT bilan to‘lanadigan ta’minotchi; Stars/Premium (TON) ga ta’sir qilmaydi | **50 USDT**: `50000000`       |
| `SUPPLIER_MAX_DAILY_MICRO_USDT`     | 24 soatda bitta ta’minotchiga ko‘pi bilan qancha (kodda standart: 500 USDT)                                                                     | **100 USDT**: `100000000`     |
| `SUPPLIER_CONFIRM_TIMEOUT_MS`       | ta’minotchi javobini qancha kutish                                                                                                              | yozilmaydi (45 daqiqa qoladi) |

**Nima uchun bitta buyurtma limiti kunlikdan kichik.** Aksincha bo‘lsa, ular orasidagi narxli paket bitta buyurtma tekshiruvidan
o‘tadi-yu, har urinishda kunlik limitda `HELD` bo‘ladi. Worker boot’da buni log’da ogohlantiradi
(`SUPPLIER_MAX_PER_ORDER_MICRO_USDT is above SUPPLIER_MAX_DAILY_MICRO_USDT`). 100 USDT kunlik limitga 50 USDT lik paketdan ko‘pi
bilan ikkitasi sig‘adi.

**Qimmat paketlar boshida o‘chiq qoladi.** Tannarxi 50 USDT dan oshgan paket to‘lovdan keyin `HELD` (`LIMIT_PER_ORDER`) bo‘ladi va
6 soatdan keyin pul qaytadi — mijoz uchun yomon. `catalog-games` hamma paketni o‘chiq qo‘shgan; panelda quyidagilarni **yoqmang**
(BuyPin ochiq narxi, 2026-12-15, USD): Arena Breakout 6820 (81), Delta Force 8100 (79) va 16200 (160), Honor of Kings 8360 (86),
Magic Chess 3688 (51), 5532 (76) va 9288 (127), Mobile Legends 5532 (74) va 9288 (124). 40–50 USD dagilarni (Mobile Legends 3688 — 49, Honor of Kings 4180 — 43, Arena Breakout 3400 — 41) ham reseller narxi ko‘rinmaguncha yoqmagan ma’qul. Limitni oshirish — keyin, alohida qaror bilan.

```bash
setv worker.env BUYPIN_COST_SURCHARGE_BPS 0 \
  && setv worker.env BUYPIN_MIN_BALANCE_MICRO_USDT 5000000 \
  && setv worker.env SUPPLIER_MAX_PER_ORDER_MICRO_USDT 50000000 \
  && setv worker.env SUPPLIER_MAX_DAILY_MICRO_USDT 100000000 \
  && setv worker.env BUYPIN_MODE live \
  && $C up -d --force-recreate --no-deps worker; sleep 60; $C ps worker
$C logs --tail 30 worker
```

Kutiladi: `(healthy)`; log’da «Invalid environment» va «SUPPLIER_MAX_PER_ORDER_MICRO_USDT is above» yo‘q; keyingi daqiqalarda
`priceSourceRefused` alerti yo‘q. Healthy bo‘lmasa — 4-bo‘limdagi orqaga qaytish buyrug‘i.

### 5a. Birinchi buyurtma — faqat do‘kon orqali

**BuyPin panelida qo‘lda xarid qilinmaydi** (sinov uchun ham): u bizning javobi yo‘qolgan buyurtmamizdek ko‘rinadi.

1. Panelda **bitta** o‘yin (4a da 200 bergan): BUYPIN marshrutini yoqing, eng arzon paketni yoqing, mahsulotni yoqing.
   Kutiladi: o‘yin do‘konda chiqadi, ID kiritilganda nik ko‘rinadi.
2. O‘z hisobingizdan o‘z o‘yin hisobingizga eng arzon paketni do‘kon orqali sotib oling.
   Kutiladi: 30 daqiqa ichida `DELIVERED`, valyuta o‘yinga tushgan, botda «yetkazildi» xabari, `supplierAdapterDown` yo‘q.
3. `DELIVERED` bo‘lmasa yoki `NEEDS_REVIEW` ga tushsa — boshqa o‘yinni yoqmang, mahsulotni o‘chiring, dasturchiga yozing.

### 5b. ORDER LIST uchun recorder qayta

Birinchi buyurtma `DELIVERED` bo‘lgach, 4a dagi buyruqni **o‘sha o‘yin kaliti va o‘sha Player ID (Zone ID)** bilan qayta yurgizing.

Kutiladi: `ORDER LIST {"rows":N,"productIdIsAPackOfThePriceLists":N,"gameUserIdIsThePlayer":1 yoki ko‘p,"createdAtHasAZone":N}` —
N ≥ 1, ikkinchi va to‘rtinchi son `rows` ga teng. Kam bo‘lsa, `GET /orders` haqidagi taxmin (docs/suppliers/buypin.md §3a)
noto‘g‘ri: javobi yo‘qolgan buyurtmani worker topa olmaydi, u qo‘lda ko‘riladi. Pul yo‘qolmaydi, lekin o‘yinlarni o‘chiring va
dasturchiga yozing.

Shundan keyin qolgan o‘yinlarni birma-bir yoqing: har birida marshrut, 50 USDT gacha paketlar, mahsulot.

## 6. Almashtirish va o‘chirish

**Almashtirish:** BuyPin kabinetida yangi kalit → 2 → 3 → `$C up -d --force-recreate --no-deps worker` → healthy bo‘lgach eski kalit kabinetda
bekor qilinadi. Worker qayta yaratilmaguncha u eski kalit bilan ishlaydi. Yangi kalit chiqarish eskisini darhol bekor qilsa, avval `off` ga
o‘ting. **Kalit sizgan bo‘lsa** — birinchi ish kabinetda bekor qilish, keyin qolgani.

**O‘yinlarni to‘xtatish:** `setv worker.env BUYPIN_MODE off && $C up -d --force-recreate --no-deps worker`. Stars va Premium davom etadi.

**Butunlay olib tashlash** (tartib muhim: fayl oxirida o‘chiriladi):

```bash
setv worker.env BUYPIN_MODE off && $E /etc/ggpin/compose.env BUYPIN_API_KEY_SOURCE --unset \
  && $C up -d --force-recreate --no-deps worker && sleep 60 && $C ps worker
```

Faqat `(healthy)` chiqqandan keyin (aks holda faylni o‘chirmang), so‘ng kalit kabinetda bekor qilinadi:

```bash
sudo shred -u "$L"
```
