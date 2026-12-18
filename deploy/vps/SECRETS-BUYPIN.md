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
  - `BUYPIN_MODE` `off` emas, kalit yo‘q yoki yaroqsiz — worker boot’da to‘xtaydi. **Istisno (D-120, S4 relizidan):** panel kalitlari
    ishlatilayotgan bo‘lsa (7-bo‘lim) panel kaliti yo‘q, o‘chirilgan yoki ochilmagani worker’ni to‘xtatmaydi — faqat o‘yinlar `NO_KEY` /
    `KEY_INVALID` sababi bilan to‘xtaydi va alert keladi; Stars/Premium ishlayveradi. Bu qoida faqat server fayli uchun.

  Shuning uchun yoqishda: avval fayl, keyin yo‘l, oxirida rejim. O‘chirishda teskarisi.

Hamma blok **bitta** shell sessiyasida. Avval:

```bash
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"
E="sudo bash /opt/ggpin/vps/env-set.sh"
K="$C -f /opt/ggpin/compose.prod.yml -f /opt/ggpin/vps/compose.keytool.yml"
# Nomlar noyob: seal runbook’i (SECRETS-SUPPLIER-SEAL.md) SEAL_NEXT/SEAL_LIVE ishlatadi, shuning uchun bitta sessiyada
# ikkalasi bajarilsa ham bu yo‘llar boshqa faylni ko‘rsatmaydi. Har mv/shred oldidan yo‘l yana literal tekshiriladi.
BP_NEXT=/etc/ggpin/secrets/.buypin_api_key.next
BP_LIVE=/etc/ggpin/secrets/buypin_api_key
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
if ! { [ "$BP_NEXT" = /etc/ggpin/secrets/.buypin_api_key.next ] || { echo "STOP: BP_NEXT noto‘g‘ri — 1-bo‘limni qayta bajaring" >&2; false; } && [ "$BP_LIVE" = /etc/ggpin/secrets/buypin_api_key ] || { echo "STOP: BP_LIVE noto‘g‘ri — 1-bo‘limni qayta bajaring" >&2; false; }; }; then :
elif ! sudo test -f "$BP_NEXT" || ! sudo test -s "$BP_NEXT"; then echo "STOP: vaqtinchalik fayl yo‘q — 2-bo‘limdan boshlang" >&2
elif sudo test -d "$BP_LIVE"; then echo "STOP: $BP_LIVE papka — qo‘lda tekshiring" >&2
else
  out=$($K run --rm --no-deps -T --name ggpin-keytool -v "$BP_NEXT:/run/ggpin-buypin/key:ro" \
    -e BUYPIN_API_KEY_FILE=/run/ggpin-buypin/key worker node dist/cli/buypin-record.js --out /tmp/buypin-record-check.json 2>&1)
  printf '%s\n' "$out" | grep '^buypin-record:'
  if printf '%s\n' "$out" | grep -qE '^buypin-record: ME +HTTP 200$'; then sudo mv -fT "$BP_NEXT" "$BP_LIVE" && echo "kalit joyida"
  else sudo rm -f "$BP_NEXT"; echo "STOP: kalit qabul qilinmadi, hech narsa o‘zgarmadi" >&2; fi
fi
sudo stat -c '%n %a %u:%g' "$BP_LIVE"      # 400 10003:10003
```

Birinchi marta yozilganda yo‘l ham qo‘shiladi (bu kalit emas, faqat fayl manzili). Fayl **bor** bo‘lgandagina:

```bash
[ "$BP_LIVE" = /etc/ggpin/secrets/buypin_api_key ] || { echo "STOP: BP_LIVE noto‘g‘ri — 1-bo‘limni qayta bajaring" >&2; false; } && sudo test -f "$BP_LIVE" && sudo test -s "$BP_LIVE" \
  && setv compose.env BUYPIN_API_KEY_SOURCE "$BP_LIVE"
```

## 4. `readonly` rejimi (hech narsa sotilmaydi)

```bash
setv worker.env BUYPIN_MODE readonly && $C up -d --force-recreate --no-deps worker
sleep 60; $C ps worker        # (healthy) bo‘lishi shart
$C logs --tail 30 worker      # «Invalid environment» yo‘q
```

**Healthy bo‘lmasa darhol orqaga** (Stars/Premium to‘xtab turibdi): `setv worker.env BUYPIN_MODE off && $C up -d --force-recreate --no-deps worker`.

Kamida bir kun kuzating: Telegram’da `supplierAdapterDown` yo‘q, balans va tarif alertlari to‘g‘ri.
`sudo bash /opt/ggpin/vps/preflight.sh --expect-running` — BuyPin qatorlarida FAIL yo‘q.

## 5. `live` rejimi

Buyurtma yuborish kodi (B4) production’da bo‘lmaguncha `live` ga o‘tmang. Qiymatlarni ega tasdiqlaydi:

| Sozlama (`worker.env`)          | Maʼnosi                                                            | Tavsiya                           |
| ------------------------------- | ------------------------------------------------------------------ | --------------------------------- |
| `BUYPIN_COST_SURCHARGE_BPS`     | narxga qo‘shimcha (100 = 1%)                                       | ega tanlaydi                      |
| `BUYPIN_MIN_BALANCE_MICRO_USDT` | shundan kam balansda o‘yin sotilmaydi                              | eng qimmat paket narxidan yuqori  |
| `SUPPLIER_MAX_DAILY_MICRO_USDT` | 24 soatda ko‘pi bilan qancha sarflanadi (kodda standart: 500 USDT) | boshida **100 USDT**: `100000000` |
| `SUPPLIER_CONFIRM_TIMEOUT_MS`   | ta’minotchi javobini qancha kutish                                 | standart qolsin                   |

Oxirgi ikki nom to‘lov yadrosi reliz bilan keladi: undan oldin yozilsa `preflight.sh` FAIL beradi.

```bash
setv worker.env BUYPIN_COST_SURCHARGE_BPS <bps> \
  && setv worker.env BUYPIN_MIN_BALANCE_MICRO_USDT <mikro-USDT> \
  && setv worker.env SUPPLIER_MAX_DAILY_MICRO_USDT 100000000 \
  && setv worker.env BUYPIN_MODE live \
  && $C up -d --force-recreate --no-deps worker; sleep 60; $C ps worker
```

Healthy bo‘lmasa — 4-bo‘limdagi orqaga qaytish buyrug‘i.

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
[ "$BP_LIVE" = /etc/ggpin/secrets/buypin_api_key ] || { echo "STOP: BP_LIVE noto‘g‘ri — 1-bo‘limni qayta bajaring" >&2; false; } && sudo shred -u "$BP_LIVE"
```

## 7. Panel orqali (D-120)

Seal kaliti yoqilgandan keyin ([SECRETS-SUPPLIER-SEAL.md](SECRETS-SUPPLIER-SEAL.md) 3-bo‘lim) BuyPin kaliti server faylisiz, admin
panelda boshqariladi. `BUYPIN_MODE` (off/readonly/live) va 5-bo‘limdagi sozlamalar avvalgidek `worker.env` da qoladi.

- **Qo‘shish yoki almashtirish:** panel → «Ta’minotchilar» → BuyPin → «Kalit qo‘shish» («Almashtirish»). Kalitni BuyPin kabinetidan
  to‘g‘ridan-to‘g‘ri maydonga joylang (toza brauzer, kengaytmalarsiz), sabab yozing, Telegram’ga kelgan kodni kiriting. Botdagi 8 belgi
  paneldagi belgilar bilan bir xil bo‘lishi shart, aks holda kodni kiritmang. Yangi kalit **darhol** kuchga kiradi, worker uni restartsiz
  ≤ 60 s ichida ishlata boshlaydi. Kuting: worker tekshiruvi `OK`, oxirgi 4 belgi kabinetdagi kalitniki. `REJECTED` chiqsa o‘yin sotuvi
  to‘xtagan — to‘g‘ri kalitni qayta kiriting. Almashtirishdan keyin eski kalitni kabinetda bekor qiling.
- **O‘chirish:** «O‘chirish» → sabab → kod. O‘yin sotuvi darhol to‘xtaydi (buyurtmalar HELD), Stars va Premium ishlaydi. Panel qatori
  bir marta paydo bo‘lgach, o‘chirilgan kalit o‘rniga server faylidagi kalit **ishlatilmaydi**; sotuvni qaytarish — panelda yangi kalit.
- **Fayl kaliti (ega qarori Q4):** panelning birinchi kaliti `OK` bo‘lgach server fayli kerak emas — nusxa qancha kam bo‘lsa, shuncha
  xavfsiz. Tartib (fayl oxirida o‘chiriladi):

  ```bash
  $E /etc/ggpin/compose.env BUYPIN_API_KEY_SOURCE --unset && $C up -d --force-recreate --no-deps worker && sleep 60 && $C ps worker
  ```

  Faqat `(healthy)` chiqqandan va panelda tekshiruv yana `OK` (manba — panel) bo‘lgandan keyin:

  ```bash
  [ "$BP_LIVE" = /etc/ggpin/secrets/buypin_api_key ] || { echo "STOP: BP_LIVE noto‘g‘ri — 1-bo‘limni qayta bajaring" >&2; false; } && sudo shred -u "$BP_LIVE"
  ```

  **`live` rejimida (S6 eslatmasi):** hozirgi `preflight.sh` `BUYPIN_MODE` `off` emas, fayl kaliti yo‘q bo‘lsa FAIL beradi. Fayl kaliti
  o‘chirilishidan oldin S6 relizi preflight’ni «panel kaliti `OK` — fayl shart emas» holatiga o‘rgatishi kerak; ungacha bu qadamni
  `live` da bajarmang.

- **Kalit sizgan bo‘lsa:** birinchi ish — BuyPin kabinetida bekor qilish, keyin panelda yangi kalit.
