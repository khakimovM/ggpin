# BuyPin (o‘yin to‘ldirish)

> **Holat (2026-12-15): faqat o‘qish qismi.** Kodda narx, balans, tarif va nik tekshirish bor;
> buyurtma yuborish (`POST /order`) yo‘q. Qaror: D-107, D-108.
>
> Belgilar: **ochiq javob** — kalitsiz haqiqiy javobda ko‘rilgan; **hujjat** — BuyPin
> OpenAPI’si yoki qo‘llanmasidan, kalit bilan tekshirilmagan.

## 1. Umumiy

| Band         | Qiymat                                                                        | Belgi       |
| ------------ | ----------------------------------------------------------------------------- | ----------- |
| Asosiy URL   | `https://buypin.net/api/v1` (kodda qat’iy; redirect’ga ergashilmaydi)         | ochiq javob |
| Auth         | `X-API-Key: <do‘kon kaliti>`                                                  | hujjat      |
| Javob        | `{ success, data }` yoki `{ success: false, message }`                        | hujjat      |
| Limit        | 60 so‘rov/daqiqa, 4 buyurtma/s                                                | hujjat      |
| Narx         | USD, satr (`"2.656"`); reseller kaliti bilan yakuniy narx                     | ochiq javob |
| Balans       | `/me` → `data.wallet.balance`, JSON son (`100.50`)                            | hujjat      |
| Tariflar     | Reseller (narx) va Validation (nik tekshirish), ikkalasi ham majburiy (D-108) | hujjat      |
| Test rejimi  | yo‘q                                                                          | hujjat      |
| IP whitelist | hujjatda aytilmagan                                                           | nomaʼlum    |

## 2. O‘yinlar (2026-12-15 dagi ochiq javob)

Ro‘yxat kodda (`apps/worker/src/adapters/buypin/buypin-games.ts`); undan tashqaridagi o‘yin so‘ralmaydi.
«Sotsa bo‘ladi» — faol va avtomatik yetkaziladigan paketlar.

| Kalit                   | O‘yin                | Zona kerak | Jami | Faol | Sotsa bo‘ladi |
| ----------------------- | -------------------- | ---------- | ---- | ---- | ------------- |
| `pubg-mobile-buykos-v2` | PUBG Mobile (FAST)   | yo‘q       | 6    | 6    | 4             |
| `pubg-mobile-r2`        | PUBG Mobile (PACKS)  | yo‘q       | 11   | 11   | 11            |
| `mobile-legends-global` | Mobile Legends       | **ha**     | 16   | 16   | 16            |
| `free-fire-cis-new`     | Free Fire (CIS)      | yo‘q       | 15   | 15   | 15            |
| `standoff2-buydon`      | Standoff 2           | yo‘q       | 4    | 4    | 4             |
| `magic-chess`           | Magic Chess Go Go    | **ha**     | 19   | 19   | 19            |
| `honor-of-kings`        | Honor of Kings       | yo‘q       | 10   | 10   | 10            |
| `blood-strike`          | Blood Strike         | yo‘q       | 11   | 11   | 11            |
| `arena-breakout`        | Arena Breakout       | yo‘q       | 8    | 8    | 8             |
| `delta-force`           | Delta Force          | yo‘q       | 12   | 12   | 12            |
| `oxide`                 | Oxide: Survival Isl. | yo‘q       | 15   | 11   | 11            |

- PUBG Mobile (FAST) da 3850 UC va 8100 UC `fulfillment: "manual"`: narx olmaydi.
- `is_active: false` (Oxide’da 4 ta, narxi `"0.000"`), `stock: 0`, notanish `fulfillment` yoki USD
  bo‘lmagan valyuta: narx olmaydi.
- Paketlar ichida «2x», pass va to‘plamlar ham bor. D-108 (6) bo‘yicha ular sotilmaydi: kod nomga
  qarab ajratmaydi, adminga faqat kerakli paketning kodini yozish yetarli.

**`Sku.supplierSku`:** `<o‘yin kaliti>/<mahsulot id>`, masalan `pubg-mobile-buykos-v2/60uc`,
`mobile-legends-global/13`. Boshqa shakl yoki boshqa o‘yin — paketga narx yozilmaydi.

**Katalogga kiritilganlari** (nofaol, `catalog-games` buyrug‘i, docs/03 «Seed»): 9 o‘yin, 68 paket. Kodlar 2026-12-16 da ochiq javobdan
qayta tekshirilgan, o‘zgarmagan. Kiritilmagan ro‘yxatlar:

- `pubg-mobile-r2` — oddiy UC yo‘q, faqat Prime, «First Purchase» va material to‘plamlari.
- `oxide` — «125 + 20 WEB BONUS» qaysi valyuta ekani yozilmagan; BuyPin’dan so‘raladi.

ID uzunligi BuyPin hujjatida hech bir o‘yin uchun yozilmagan. Shakl faqat raqam qabul qiladi: PUBG Mobile 8–12 xona (tasdiqlangan dizayn matni),
qolganlari 1–32 (cheklov yo‘q degani). Egasining qarori (2026-12-16): shunday qoladi, ID’ni to‘lovdan oldin BuyPin tekshiruvi tasdiqlaydi. ID’da harf
bo‘lsa, forma uni hozir qabul qilmaydi: kalit ulangach har o‘yin haqiqiy ID bilan tekshiriladi (docs/03 «Seed», `--sync-form`).

## 3. Ishlatiladigan so‘rovlar

| So‘rov                                | Nima uchun                       | Chegara (bizda)     |
| ------------------------------------- | -------------------------------- | ------------------- |
| `GET /me`                             | balans va tariflar, har 5 daqiqa | READ: ≤ 19/daqiqa   |
| `GET /games/{kalit}/products`         | narx (faqat `live`)              | READ (umumiy)       |
| `POST /games/{kalit}/validate-player` | nik tekshirish, bepul            | LOOKUP: ≤ 30/daqiqa |
| `GET /orders?per_page=5`              | faqat `buypin:record`            | 1,5 soniyada bitta  |

Jami ≤ 49/daqiqa, qolgani kelajakdagi buyurtmalar uchun. Timeout 8 s, javob ≤ 512 KB, ro‘yxatda ≤ 1000
mahsulot. 429 kelsa `Retry-After` gacha (bo‘lmasa 60 s, ko‘pi 10 daqiqa) to‘xtaydi: nik tekshirishdagi 429
faqat nik tekshirishni, o‘qishdagisi hammasini. Keyingi qisqaroq `Retry-After` pauzani qisqartirmaydi.

## 4. Nik tekshirish natijalari

| Javob                                                      | Natija                             |
| ---------------------------------------------------------- | ---------------------------------- |
| 200, `success: true`, ko‘rinadigan `data.username`         | `FOUND`                            |
| 422, `success: false`, shu o‘yinda avval nik topilgan      | `NOT_FOUND`                        |
| 422, shu o‘yinda hali birorta nik topilmagan               | `UNAVAILABLE`                      |
| 200, lekin nik yo‘q, bo‘sh yoki faqat ko‘rinmas belgilar   | `UNAVAILABLE`                      |
| 401, 403, 404, 429, 5xx, redirect, timeout, notanish shakl | `UNAVAILABLE`                      |
| ID/zona shakli o‘yinga mos emas                            | `UNAVAILABLE`, so‘rov yuborilmaydi |

Hujjatda 422 ikki xil maʼnoda: «bu o‘yinda validator yo‘q» yoki «tekshiruv o‘tmadi». Matnga
tayanilmaydi. Nik o‘yinchi ID’siga (yoki ID + zonaga) yoki to‘ldirgichga (`n/a`, `null`, `undefined`,
`unknown`, `none`, `-`) teng bo‘lsa ham `UNAVAILABLE`: u hech kimni tasdiqlamaydi. Worker qayta ishga tushgach birinchi nik topilguncha noto‘g‘ri ID ham
«hozir tekshirib bo‘lmadi» deb ko‘rinadi: bu ataylab, soxta «topilmadi» dan xavfsizroq.

**To‘lovdan keyingi qayta tekshiruv (B4 uchun shart).** 422 dan chiqarilgan «topilmadi» — taxmin, dalil emas.
`recipientFor` (`fulfill-recipient.ts`) esa `NOT_FOUND` da to‘langan buyurtmani FAILED + refund qiladi. Shuning
uchun klient `NOT_FOUND` emas, `NOT_RECOGNIZED` qaytaradi va u adapter javobiga faqat
`recipientResult(check, moment)` orqali aylanadi: `BEFORE_PAYMENT` da `NOT_FOUND`, `AFTER_PAYMENT` da
`UNAVAILABLE` (qayta urinish, oxirida HELD). `validateRecipient` hozir qaysi paytda chaqirilganini bilmaydi:
B4 bu belgini `FulfillmentAdapter` shartnomasiga qo‘shadi, bilolmasa `AFTER_PAYMENT` ni tanlaydi.

## 5. Sog‘liq (health) va alertlar

DOWN: Reseller yoki Validation tarifi yo‘q/tugagan, 401 yoki BuyPin’ning o‘z 403 javobi (`success: false`), notanish javob shakli, balans <
`BUYPIN_MIN_BALANCE_MICRO_USDT`, yoki 15 daqiqadan ortiq javob yo‘q. Qisqa uzilish oxirgi yaxshi holatni
o‘zgartirmaydi. Egaga: `supplierAdapterDown`, `supplierLowBalance` (bir sabab 6 soatda ko‘pi bilan bir marta, orada tuzalib yana buzilsa ham),
`supplierTariffExpiring` (tugashiga 3 kun qolganda, kuniga bir marta). Balans miqdori alert va log’da yo‘q.

## 6. Sozlamalar (faqat fulfillment worker)

| Env                             | Maʼnosi                                                                |
| ------------------------------- | ---------------------------------------------------------------------- |
| `BUYPIN_MODE`                   | `off` (standart) / `readonly` / `live`                                 |
| `BUYPIN_API_KEY_FILE`           | kalit fayli (Docker secret); production’da yagona yo‘l                 |
| `BUYPIN_API_KEY`                | faqat dev/test; production rad etadi                                   |
| `BUYPIN_COST_SURCHARGE_BPS`     | narxga qo‘shiladi, yuqoriga yaxlitlanadi; `live` da majburiy (0..5000) |
| `BUYPIN_MIN_BALANCE_MICRO_USDT` | eng kam balans (1 USD = 1000000); `live` da majburiy                   |

- `off`: kalit o‘qilmaydi, so‘rov yo‘q. Dry run’da har qanday rejim `off` kabi ishlaydi, `live` esa
  boot’da rad etiladi. `live` faqat production’da.
- `live` narxida **narx sakrashidan himoya yo‘q**: faqat keng chegara (0,05..1000 USD) bor. Himoya B4 da, narx
  manbasi cost sync’ga ulanishidan oldin qo‘shiladi.
- `readonly`: balans, tarif, nik; narx yozilmaydi, hech narsa sotilmaydi.
- API va bankfeed konteynerlari har qanday `BUYPIN_*` ni rad etadi.
- Production: `buypin_api_key` Docker secret’i faqat `worker` da. Kalit fayli bo‘lmasa ham do‘kon ishga tushadi
  (`off`). Kalitni yozish, `readonly`, `live`, o‘chirish: [SECRETS-BUYPIN.md](../../deploy/vps/SECRETS-BUYPIN.md).

## 7. Haqiqiy javobni yozib olish (ega)

```bash
npm run build --workspace=worker
cd apps/worker
BUYPIN_API_KEY_FILE=<kalit fayli> node dist/cli/buypin-record.js \
  --out buypin-record-1.json --game mobile-legends-global --player <ID> --zone <zona>
```

`npm run buypin:record` ham bor, lekin npm buyruq qatorini (o‘yinchi ID’sini) ekranga va log’iga yozadi.
Faqat o‘qiydi: `/me`, narxlar, bitta nik, oxirgi 5 buyurtma. Faylga qiymatlar emas, shakl yoziladi
(kalit, balans, narx, ism, email, ID, zona, nik, buyurtma raqami yashirilgan; xato matni ochiq). Fayl nomi
`buypin-record…json` bo‘lishi shart: u `.gitignore` da. Qisqa ID, zona yoki nik matnda tasodifan uchrasa vosita
yozishni rad etadi — boshqa o‘yinchi bilan urining. Commit’dan oldin baribir ko‘zdan kechiring.

## 8. Nomaʼlumlar

1. Kalit bilan `/me` va `validate-player` ning haqiqiy shakli; har o‘yinda validator bormi.
2. 422 matnlari: «validator yo‘q» va «ID noto‘g‘ri» farqi.
3. Reseller narxi ochiq narxdan qancha past.
4. Tugagan tarifda `has_active_tariff` qachon `false` bo‘ladi.
5. Buyurtmada o‘z raqamimizni (idempotency) berish mumkinmi: hujjatda yo‘q.
