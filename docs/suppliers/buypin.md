# BuyPin (o‘yin to‘ldirish)

> **Holat (2026-12-16): kod to‘liq, haqiqiy BuyPin bilan hali sinalmagan.** Narx, balans, tarif, nik,
> buyurtma yuborish va kuzatish bor. Sotish faqat `BUYPIN_MODE=live` da. Qaror: D-107, D-108.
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

| So‘rov                                | Nima uchun                         | Chegara (bizda)     |
| ------------------------------------- | ---------------------------------- | ------------------- |
| `GET /me`                             | balans va tariflar, har 5 daqiqa   | READ: ≤ 16/daqiqa   |
| `GET /games/{kalit}/products`         | narx (faqat `live`)                | READ (umumiy)       |
| `POST /games/{kalit}/validate-player` | nik tekshirish, bepul              | LOOKUP: ≤ 22/daqiqa |
| `POST /games/{kalit}/order`           | **xarid**, buyurtma umrida bir     | ORDER: ≤ 19/daqiqa  |
| `POST /games/{kalit}/order/status`    | buyurtma holati, 5 s da bir        | ORDER (umumiy)      |
| `GET /orders?page&per_page=100`       | javobi yo‘qolgan buyurtmani izlash | ORDER (umumiy)      |
| `GET /orders?per_page=5`              | faqat `buypin:record`              | 1,5 soniyada bitta  |

To‘lovdan keyingi narx va nik so‘rovlari ham ORDER yo‘lagida. Jami ≤ 57/daqiqa. Timeout 8 s (xaridda 14,5 s), javob ≤ 512 KB, ro‘yxatda ≤ 1000
mahsulot. Bitta narx yangilanishida har o‘yin ro‘yxati bir marta o‘qiladi va mahsulotlarga umumiy (11 ro‘yxat READ budjetiga sig‘adi). 429 kelsa `Retry-After` gacha (bo‘lmasa 60 s, ko‘pi 10 daqiqa) to‘xtaydi: nik tekshirishdagi 429
faqat nik tekshirishni, o‘qish yoki buyurtmadagisi hammasini. Keyingi qisqaroq `Retry-After` pauzani qisqartirmaydi.
Nik tekshirishdagi 429 pauzasida yangi xarid ham boshlanmaydi: limit bitta kalitga umumiy.

## 3a. Buyurtma (kod: `buypin.adapter.ts`, `buypin-orders.ts`, `buypin-order-parsers.ts`)

Idempotentlik kaliti ham, o‘z raqamimiz uchun maydon ham yo‘q (hujjat). Shuning uchun xarid buyurtma umrida bir marta
yuboriladi, qolgan hammasi faqat o‘qish. Yadro qoidalari: `docs/06` «Idempotentlik kalitisiz ta’minotchi».

| Xarid javobi                                                      | Biz nima deymiz                                      | Belgi  |
| ----------------------------------------------------------------- | ---------------------------------------------------- | ------ |
| 2xx, `data.order_id` bor, `product_id` so‘ralgani bilan bir       | SENT, ID javobdan olinadi                            | hujjat |
| 401, 403, 404, 422 — BuyPin’ning o‘z `success: false` javobi; 429 | rad: NEEDS_REVIEW, avtomatik refund **yo‘q**         | hujjat |
| 5xx, timeout, uzilish, redirect, notanish shakl yoki boshqa 4xx   | UNKNOWN → `GET /orders` dan izlash, qayta xarid yo‘q | hujjat |

- Node `fetch` oddiy matnli POST’ni **421** javobida o‘zi takrorlaydi (mahalliy serverda 2 ta POST ko‘rilgan). Shuning uchun
  xarid tanasi oqim (stream) bilan yuboriladi: uni `fetch` qayta yubora olmaydi (`buypin-one-post.spec.ts`).
- Xariddan (SENDING yozuvidan) oldin balans ≥ buyurtma narxi tekshiriladi; yetmasa 2 daqiqada ko‘pi bilan bir marta `/me` qayta
  o‘qiladi. Baribir yetmasa — HELD `NO_ADAPTER` va `supplierLowBalance` alerti; balans to‘ldirilgach buyurtma o‘zi ketadi.
- Holat: `completed`, `delivered` → yetkazildi; `failed`, `refunded` → refund; **boshqa har qanday holat** — hali jarayonda
  (hujjat shunday deydi), vaqt tugasa odam ko‘radi.
- Adapter yozadigan `detail` faqat o‘zimizning qat’iy kodlarimiz: BuyPin matni, o‘yinchi ID’si, zona va nik yozilmaydi.
- **TAXMIN (hujjatda yo‘q):** `GET /orders` qatorining maydonlari. Webhook maydonlari (`order_id`, `status`, `product_id`,
  `game_user_id`, `game_zone_id`) va `created_at` (vaqt mintaqasi bilan), sahifalash `meta.current_page` / `meta.last_page`
  deb olingan. Boshqacha bo‘lsa ro‘yxat «o‘qilmadi» (UNAVAILABLE) deb sanaladi va javobi yo‘qolgan buyurtma NEEDS_REVIEW’ga
  boradi: pul yo‘qolmaydi, qo‘l ishi ko‘payadi. Ko‘pi bilan 5 sahifa; oxirigacha o‘qilmagani ham UNAVAILABLE.
- **TAXMIN tekshiruvi:** ID’si ma’lum buyurtmamiz ro‘yxatda boshqa `product_id` yoki `game_user_id` bilan chiqsa, maydonlarni
  noto‘g‘ri tushunganmiz: ro‘yxat UNAVAILABLE. So‘ralgan kunlarda shunday buyurtmamiz bor-u, ro‘yxatda **bittasi ham** chiqmasa — u ham
  UNAVAILABLE (log’da kodi `LIST_NOT_OURS`, notanish shaklniki `SHAPE`). Hisobga olinmaydi: 5 daqiqadan yangi buyurtma (ro‘yxat kechikishi mumkin) va `date_from` kuniga mintaqa tufayli tushmasligi
  mumkin bo‘lgani.
- **TAXMIN:** `date_from` qaysi mintaqada ekani aytilmagan, shuning uchun bir kun oldindan so‘raladi.
- Bitta mahsulotda faqat o‘yinchilari umumiy o‘yinlar bo‘lishi mumkin (ikki PUBG Mobile ro‘yxati). Boshqacha aralashma —
  nik tekshirilmaydi, mahsulot sotilmaydi.

**BuyPin panelida qo‘lda xarid qilinmaydi** (sinov uchun ham): u ro‘yxatda bizning javobi yo‘qolgan buyurtmamizdek ko‘rinadi.

**Yoqish tartibi (ega, [SECRETS-BUYPIN.md](../../deploy/vps/SECRETS-BUYPIN.md) 4–5):** `readonly` → har o‘yin uchun
`buypin:record --game … --player … [--zone …]` bilan nik tekshiruvi (§7) → `live` → **do‘kon orqali** eng arzon paket bilan bitta
haqiqiy buyurtma → u `DELIVERED` bo‘lgach `buypin:record` qayta, `ORDER LIST` qatori shu buyurtma bilan tekshiriladi. Ro‘yxat
qatori uchun kerakli birinchi buyurtma ham do‘kondan: panelda qo‘lda emas (yuqoridagi qoida).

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

**To‘lovdan keyingi qayta tekshiruv.** 422 dan chiqarilgan «topilmadi» — taxmin, dalil emas.
`recipientFor` (`fulfill-recipient.ts`) esa `NOT_FOUND` da to‘langan buyurtmani FAILED + refund qiladi. Shuning
uchun klient `NOT_FOUND` emas, `NOT_RECOGNIZED` qaytaradi va u adapter javobiga faqat
`recipientResult(check, moment)` orqali aylanadi: `BEFORE_PAYMENT` da `NOT_FOUND`, `AFTER_PAYMENT` da
`UNAVAILABLE` (qayta urinish, oxirida HELD). Paytni `validateRecipient` ning `moment` parametri aytadi, standarti
`AFTER_PAYMENT`. To‘lovdan keyingi tekshiruv ORDER yo‘lagida: mijozlarning LOOKUP budjetini yemaydi. Bir foydalanuvchi o‘yin
ID’sini daqiqada ko‘pi bilan 6 marta, soatda 40 marta tekshira oladi.

## 5. Sog‘liq (health) va alertlar

DOWN: Reseller yoki Validation tarifi yo‘q/tugagan, 401 yoki BuyPin’ning o‘z 403 javobi (`success: false`), notanish javob shakli, balans <
`BUYPIN_MIN_BALANCE_MICRO_USDT`, yoki 15 daqiqadan ortiq javob yo‘q. Qisqa uzilish oxirgi yaxshi holatni
o‘zgartirmaydi.

**Xaridlar o‘tmasa** ham DOWN, hisob joyida ko‘rinsa ham:

- xaridga 401/403 **BuyPin’ning o‘z javobi bo‘lsa** (`success: false`) — darhol, sabab `AUTH`;
- boshqa rad (404, 422, 429) yoki aniq javob yo‘qligi (5xx, timeout, HTML 403, notanish shakl) — ketma-ket **3 xil mijozda**, sabab
  `PURCHASE`. Bitta mijozning hamma muvaffaqiyatsiz xaridlari bitta sanaladi: noto‘g‘ri ID’ni takrorlagan mijoz do‘konni to‘xtata olmaydi;
- pauzadan keyin sanoq noldan boshlanadi, keyingi (uzunroq) pauza uchun **2 xil mijoz** kerak: bitta mijoz uni uzaytira olmaydi.

Hisobni va pauza uzunligini faqat **isbotlangan muvaffaqiyat** nolga tushiradi: xarid javobida BuyPin bergan buyurtma ID’si. Sog‘lom `/me`
ham, javobi yo‘qolib keyin ro‘yxatdan topilgan buyurtma ham yetarli emas. Mijoz ID’si faqat xotirada turadi, log va alertga yozilmaydi.
Javobsiz xariddan keyingi yadro pauzasi (30 s – 5 daqiqa, docs/06) esa mijozga qaramaydi.

Pauza 30 daqiqa, takrorlansa ikkilanib 6 soatgacha. Pauzada yangi sotuv ham to‘xtaydi, to‘langan buyurtma esa HELD bo‘lib kutadi (NEEDS_REVIEW emas). Worker qayta ishga tushsa pauza unutiladi.

Egaga: `supplierAdapterDown`, `supplierLowBalance` (bir sabab 6 soatda ko‘pi bilan bir marta, orada tuzalib yana buzilsa ham),
`supplierTariffExpiring` (tugashiga 3 kun qolganda, kuniga bir marta). Balans miqdori alert va log’da yo‘q.

**Admin panel uchun holat.** Fulfillment worker holatni Redis `adapter:health:BUYPIN` ga har 60 s yozadi (TTL 180 s;
`adapters/health-publish/`): `holat|sabab|rejim|vaqt`, masalan `DEGRADED|READONLY|readonly|1766050000000`. Kalit, balans yoki summa
yozilmaydi. `off` (va dry-run) → `DOWN OFF`; `readonly` → `DEGRADED READONLY` (hisob DOWN bo‘lsa `DOWN` va uning sababi); `live` →
yuqoridagi DOWN qoidalari (`RESELLER`, `VALIDATION`, `AUTH`, `SHAPE`, `UNREACHABLE`, `LOW_BALANCE`, `PAUSED`, bootdan keyin javob hali
yo‘q — `NO_ANSWER`), registrda adapter yo‘q bo‘lsa (`TON_NETWORK=testnet`) `DOWN NOT_ROUTED`, aks holda `OK`. API faqat o‘qiydi
(`%R~adapter:health:*`) va yo‘nalishning `health` / `healthCheckedAt` maydoniga beradi; kalit yo‘q (worker to‘xtagan, TTL tugagan) yoki
o‘qib bo‘lmasa — `UNKNOWN`. `healthCheckedAt` — worker holatni oxirgi marta e’lon qilgan (yozgan) vaqt, BuyPin’dan oxirgi javob vaqti emas: u har 60 s yangilanadi, hisob esa har 5 daqiqada so‘raladi. Router bu qiymatni o‘qimaydi: u adapterning o‘zidan so‘raydi. Panel BUYPIN yo‘nalishi yoki shu yo‘nalishli
mahsulot yoqilayotganda holat `OK` bo‘lmasa ogohlantiradi (bloklamaydi).

## 6. Sozlamalar (faqat fulfillment worker)

| Env                             | Maʼnosi                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `BUYPIN_MODE`                   | `off` (standart) / `readonly` / `live`                                                                                                   |
| `BUYPIN_API_KEY_FILE`           | kalit fayli (Docker secret); production’da yagona yo‘l                                                                                   |
| `BUYPIN_API_KEY`                | faqat dev/test; production rad etadi                                                                                                     |
| `BUYPIN_COST_SURCHARGE_BPS`     | BuyPin balansini to‘ldirish xarajati (ustama emas): tannarxga qo‘shiladi, yuqoriga yaxlitlanadi; `live` da majburiy (0..5000), boshida 0 |
| `BUYPIN_MIN_BALANCE_MICRO_USDT` | eng kam balans (1 USD = 1000000); `live` da majburiy                                                                                     |

- `off`: kalit o‘qilmaydi, so‘rov yo‘q. Dry run’da har qanday rejim `off` kabi ishlaydi, `live` esa
  boot’da rad etiladi. `live` faqat production’da.
- `live` narxida himoya: 0,05..1000 USD chegarasi va oxirgi 24 soatdagi narxdan ko‘pi bilan ±20% farq; rad etilsa yoki
  ro‘yxatda mahsulotning birorta paketi bo‘lmasa `priceSourceRefused` alerti (scope `BUYPIN`).
- **Valyuta.** BuyPin narx ro‘yxatida `currency` maydoni **yo‘q** (na hujjatda, na ochiq javobda): USD ekani faqat hujjat matnida.
  Shuning uchun yorliqsiz narx faqat javob aynan hujjatdagi shaklda bo‘lsa olinadi (`id, name, image, price, is_active, stock,
fulfillment, delivery_note`). Notanish maydon chiqsa va `currency: "USD"` bo‘lmasa — narx yo‘q, worker log’i va
  `buypin:record` maydon nomini aytadi. `/me` balansida ham valyuta yo‘q: boshqa valyuta yozilsa o‘qilmaydi.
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
(kalit, balans, narx, ism, email, ID, zona, nik, buyurtma raqami yashirilgan; xato matni ochiq). Narx so‘rovida `prices` (valyuta qayerdan
olingani, notanish maydonlar, nechta narx), `/orders` da `assumptions` (§3a taxminlariga nechta qator mos) ham yoziladi; ekranda
`PRICES WITHOUT A CURRENCY` chiqsa `live` ni yoqmang. `ORDER LIST` faqat birinchi do‘kon buyurtmasidan keyin maʼno beradi (undan
oldin `rows: 0`): o‘shanda sonlar `rows` dan kam bo‘lsa o‘yinlar o‘chiriladi (§3a yoqish tartibi). Production serverda shu vosita
bir martalik `keytool` konteynerida yurgiziladi (SECRETS-BUYPIN.md 4a). Fayl nomi
`buypin-record…json` bo‘lishi shart: u `.gitignore` da. Qisqa ID, zona yoki nik matnda tasodifan uchrasa vosita
yozishni rad etadi — boshqa o‘yinchi bilan urining. Commit’dan oldin baribir ko‘zdan kechiring.

## 8. Nomaʼlumlar

1. Kalit bilan `/me` va `validate-player` ning haqiqiy shakli; har o‘yinda validator bormi.
2. 422 matnlari: «validator yo‘q» va «ID noto‘g‘ri» farqi.
3. Reseller narxi ochiq narxdan qancha past.
4. Tugagan tarifda `has_active_tariff` qachon `false` bo‘ladi.
5. `GET /orders` qatori va sahifalash shakli, `date_from` mintaqasi (§3a dagi taxminlar).
6. Buyurtmada o‘z raqamimizni (idempotency) berish mumkinmi: hujjatda yo‘q.
