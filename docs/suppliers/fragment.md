# Fragment (Telegram Stars va Premium)

> **Holat (2026-11-12): hamma band «taxmin».** Fragment’ning rasmiy API’si yo‘q. Quyidagilar
> ochiq manbalardan (pastda) olingan va tekshirilmagan. Ega `fragment:record` vositasini
> ishga tushirgach, har band yozib olingan fixture bilan solishtiriladi va belgisi
> **«fixture’dan»** ga o‘zgaradi (yoki tuzatiladi).
>
> Belgilar: **taxmin** — manbadan yoki mantiqdan, tekshirilmagan; **fixture’dan** —
> staging’dan bosh sessiya ko‘rib chiqib repoga ko‘chirgan fixture bilan tasdiqlangan
> (`apps/worker/src/adapters/fragment/__fixtures__/`). Vositaning o‘zi repoga hech narsa yozmaydi.

## 1. Umumiy tuzilma

| Band             | Qiymat                                                                                       | Belgi  |
| ---------------- | -------------------------------------------------------------------------------------------- | ------ |
| Asosiy manzil    | `https://fragment.com` (faqat shu host; boshqa host yoki unga redirect → to‘xtash)           | taxmin |
| Ichki API        | `POST https://fragment.com/api?hash=<hash>`                                                  | taxmin |
| So‘rov tanasi    | `application/x-www-form-urlencoded; charset=UTF-8`; `method=<metod nomi>` + metod maydonlari | taxmin |
| Javob            | JSON; muvaffaqiyatsizlikda `{"error": "..."}`                                                | taxmin |
| Sessiya          | brauzer cookie’lari (Telegram orqali kirish + TON Connect hamyon ulanishi)                   | taxmin |
| Stars sahifasi   | `GET /stars/buy` (HTML)                                                                      | taxmin |
| Premium sahifasi | `GET /premium/gift` (HTML)                                                                   | taxmin |
| Testnet          | yo‘q: Fragment + TON birga faqat mainnet’da (plan §8)                                        | taxmin |

## 2. `hash` qanday olinadi

- Sahifa HTML’ida `/api?hash=<hex>` qatori bor; JS ichida `\/api?hash=...` ko‘rinishida
  (JSON-escape) bo‘lishi mumkin. Ajratish: avval `\/` → `/`, keyin `\/api\?hash=([a-fA-F0-9]+)`.
  **taxmin**
- `hash` sahifaga bog‘liq va vaqt o‘tishi bilan almashadi. API `"Bad request"` qaytarsa —
  sahifani qayta olib, yangi `hash` bilan bir marta qayta urinish. **taxmin**
- `hash` sir sifatida qaraladi: log’ga va fixture’ga tushmaydi (`<REDACTED:hash>`).

## 3. So‘rov sarlavhalari (API chaqiruvi)

| Sarlavha           | Qiymat                                                     | Belgi  |
| ------------------ | ---------------------------------------------------------- | ------ |
| `Accept`           | `application/json, text/javascript, */*; q=0.01`           | taxmin |
| `Content-Type`     | `application/x-www-form-urlencoded; charset=UTF-8`         | taxmin |
| `Origin`           | `https://fragment.com`                                     | taxmin |
| `Referer`          | sahifa manzili (masalan, `https://fragment.com/stars/buy`) | taxmin |
| `X-Requested-With` | `XMLHttpRequest`                                           | taxmin |
| `Cookie`           | sessiya cookie’lari                                        | taxmin |

Redirect’lar avtomatik kuzatilmaydi (`redirect: manual`): API javobidagi redirect — xato holati.

## 4. Cookie’lar

| Nomi             | Vazifasi                                                                            | Belgi  |
| ---------------- | ----------------------------------------------------------------------------------- | ------ |
| `stel_ssid`      | sessiya identifikatori                                                              | taxmin |
| `stel_dt`        | brauzer vaqt zonasi siljishi (masalan, `-300`); sir emas, lekin baribir yashiriladi | taxmin |
| `stel_token`     | Telegram orqali kirish tokeni                                                       | taxmin |
| `stel_ton_token` | ulangan TON hamyon sessiyasi; yo‘q bo‘lsa to‘lov havolasi olinmaydi                 | taxmin |

- Har javobdagi `Set-Cookie` cookie to‘plamini yangilaydi (`Max-Age=0` yoki o‘tgan `Expires` →
  o‘chirish; boshqa `Domain` → e’tiborsiz). Bu `FragmentSession` yangilanishining asosi (S7).
- Sessiya umri noma’lum (docs/06: 2–3 hafta kuzatiladi). **taxmin**

## 5. Metodlar (Stars)

| #   | Metod                  | So‘rov maydonlari                                                                                                                     | Javob (kutilgan)                                                                                                                                                                            | Pul bilan bog‘liqmi                               | Belgi  |
| --- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------ |
| 1   | `searchStarsRecipient` | `query` (username, `@`siz), `quantity` (bo‘sh)                                                                                        | `{"ok":true,"found":{"recipient":"<shaffof id>","name":"...","photo":"<img ...>","myself":bool}}`; topilmasa `{"error":"No Telegram users found."}` (ekrandan, 2026-12-16)                  | yo‘q                                              | taxmin |
| 2   | `initBuyStarsRequest`  | `recipient` (1-javobdan), `quantity` (masalan, `50`), `payment_method` (`ton`)                                                        | `{"req_id":"...","amount":"<TON, o‘nlik>", ...}`                                                                                                                                            | so‘rov yaratadi, pul yo‘q                         | taxmin |
| 3   | `getBuyStarsLink`      | `id` (= `req_id`), `transaction=1`, `show_sender` (`0`/`1`), `account` (TON Connect account JSON), `device` (TON Connect device JSON) | `{"ok":true,"transaction":{"validUntil":<unix>,"messages":[{"address":"<Fragment manzili>","amount":"<nanoton>","payload":"<base64 BOC>"}]},"confirm_method":"...","confirm_params":{...}}` | tranzaksiya **tavsifi**; imzolanmaguncha pul yo‘q | taxmin |
| —   | `updateStarsBuyState`  | `quantity`                                                                                                                            | narx/holat yangilanishi (narx manbai bo‘lishi mumkin, `CostSource`)                                                                                                                         | yo‘q                                              | taxmin |

- `account` qiymati: `{"address":"0:<hex>","chain":"-239","walletStateInit":"<base64>","publicKey":"<hex>"}`
  (TON Connect `account` shakli). Fragment uni `stel_ton_token` dagi hamyon bilan solishtirsa
  kerak. **taxmin**
- `payload` — matnli izohli BOC. **Yozib olingan (2026-12-07, 6-bo‘lim):** izoh `<N> Telegram Stars` + bo‘sh qator + `Ref#<Fragment ref>`;
  username **yo‘q**, Ref — `req_id` emas. Eski taxmin («izohda qabul qiluvchi username bo‘lishi mumkin») yozuv bilan rad etildi;
  baribir fixture’da `payload` butunlay `<REDACTED:payload>` bo‘ladi, izoh esa faqat shablon sifatida (`linkPayloads[].comment`).
- `confirm_method`/`confirm_params` — Fragment sahifasi imzolangan BOC ni qaytarib yuboradigan
  usul. Yozib olish vositasi bu metodni **chaqirmaydi** (ruxsat ro‘yxatida yo‘q). Adapter (S8)
  uchun: yuborishni biz o‘zimiz TON tarmog‘iga qilamiz; Fragment’ga BOC qaytarish kerakmi — ochiq
  savol (6-bo‘lim). **taxmin**

## 6. Metodlar (Premium) — P6-S0a’dan boshlab yozib olinadi

**Holat (2026-12-08).** Premium ega yozuvi bilan tasdiqlandi: `fragment:record` 2026-12-07T19-56-07-551Z (format 6, pulsiz, TON
yuborilmagan, sanitizatsiya qilingan staging). Repodagi fixture: `__fixtures__/fragment-premium-recorded.ts` (kalitlar va turlar
yozuvdagidek; `req_id`, `confirm_params.id`, recipient, ism, rasm, init matnlari, `from` va payload — sintetik; summa, muddat va
Fragment payee manzili — yozuvdagidek). Parser (`RECORDED_FRAGMENT_PARSER`) endi `verifiedFor('PREMIUM') = true`: search, init va
link o‘z strict Zod sxemalari bilan o‘qiladi (`fragment-parser-schemas.ts`: `PremiumSearchFoundSchema`, `PremiumInitSchema`,
`PremiumLinkSchema`), notanish kalit yoki shakl — SHAPE, `{"error": ...}` — DENIED, qidiruvdagi ikki jumladan tashqari (D-111) (Stars bilan bir xil qoidalar, D-83). Nima kodda
**qat’iy** (Fragment javobi emas): slug bo‘yicha mahsulot turi, 3/6/12 oy, `REFUSED`/`PREMIUM_EXTENDS` shakli va ularning
API/worker’dagi natijasi — bular ggpin ichki kontrakti.

Sahifa: `GET /premium/gift` (API chaqiruvlarining `Referer`’i ham shu sahifa). Sahifadagi API
`hash` alohida o‘qiladi; yozuvda u Stars sahifasidagi bilan bir xil (`summary.json` →
`premiumApiHash.sameAsStars = true`). **yozib olingan (2026-12-07)**

| Metod                        | So‘rov maydonlari                                                                                | Javob (yozuvdagi shakl)                                                                                                                                                                        | Pul bilan bog‘liqmi                               | Belgi                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------- |
| `searchPremiumGiftRecipient` | `query` (username, `@`siz), `months=3`                                                           | `{"ok":true,"found":{"myself":bool,"recipient":"…","photo":"…","name":"…"}}` — Stars qidiruvi bilan bir xil; Premium’i bor akkauntda shu yoki rad (D-111)                                      | yo‘q                                              | yozib olingan (2026-12-07) |
| `initGiftPremiumRequest`     | `recipient` (qidiruv javobidan), `months`, `payment_method=ton`                                  | `{"req_id","myself","amount":"15.11","item_title","content","button"}` — Stars init’i, lekin **`to_bot` yo‘q**; `amount` — TON o‘nlik satr                                                     | so‘rov yaratadi, pul yo‘q                         | yozib olingan (2026-12-07) |
| `getGiftPremiumLink`         | `id` (= `req_id`), `transaction=1`, `show_sender=0`, `account`/`device` (`--ton-connect` bo‘lsa) | `{"ok":true,"transaction":{"validUntil","from","messages":[{"address","amount":"15110000000","payload"}]},"confirm_method":"confirmReq","confirm_params":{"id"}}` — Stars link’i bilan bir xil | tranzaksiya **tavsifi**; imzolanmaguncha pul yo‘q | yozib olingan (2026-12-07) |
| `updatePremiumState`         | —                                                                                                | noma’lum                                                                                                                                                                                       | **chaqirilmaydi** (pastga qarang)                 | taxmin                     |

- **Summa:** init `amount` ("15.11", 3 oy) nanotonda link `amount` ("15110000000") ga teng; adapter ularni solishtiradi
  (farq — REFUSED `AMOUNT_MISMATCH`). Link umri yozuvda ~120 s (Stars bilan bir xil).
- **Payee:** Premium to‘lov manzili Stars’nikidan **boshqa** akkaunt: Premium — `UQBAjaOyi2wGWlk-EDkSabqqnF-MrrwMadnwqrurKpkla4QB`,
  Stars — `UQCFJEP4WZ_mpdo0_kMEmsTgvrMHG7K_tWY16pQhKHwoOtFz` (`summary.json` → `payAddresses.premiumGift`, `starsGift`; ochiq
  ma’lumot). **`FRAGMENT_PAY_ADDRESSES` ga IKKALASI ham qo‘shilishi shart** (SA I-3 b). Premium payee ro‘yxatda bo‘lmasa, birinchi
  Premium buyurtma REFUSED `PAYEE` (HELD) oladi va latch butun adapterni yopadi — Stars ham to‘xtaydi, qayta ishga tushirishgacha.
  2026-12-08 dan live mainnet worker bunday ro‘yxat bilan boot qilmaydi (pastda, D-89 SA L-6). Yangi env o‘zgaruvchi yo‘q.
- **Payee mahsulotga bog‘langan (D-89 SA L-3, 2026-12-08).** Ikkala manzil kodda yozib olingan jadvalda turadi
  (`apps/worker/src/adapters/fragment/fragment-payees.ts`, `FRAGMENT_RECORDED_PAYEES`; fixture bilan bir xilligini test tekshiradi).
  `FRAGMENT_PAY_ADDRESSES` tekshiruvi o‘zgarmagan va birinchi ishlaydi; undan keyin: link payee’si **boshqa** mahsulotning yozib
  olingan manzili bo‘lsa (Stars link → Premium payee yoki aksincha) — REFUSED `PAYEE` (shu buyurtma HELD) **va latch**, xuddi ro‘yxatdan
  tashqari payee kabi. Latch tanlandi, chunki payee’ni mijoz o‘zgartira olmaydi (u faqat username kiritadi): bunday link Fragment
  o‘zgargani yoki o‘rtadagi odam belgisi, ya’ni hamma buyurtmaga birdek tegadi; ega `fragmentAdapterDown` (PAYEE) alertini oladi.
  Ro‘yxatdagi, lekin jadvalda yo‘q manzil bu qoida bilan baholanmaydi (faqat allowlist, avvalgidek). Imzo paytida ham
  (`ton-order-sign-checks.ts`, buyurtma qulfi ostida, Order qatorining mahsuloti bo‘yicha): boshqa mahsulot payee’si → HELD
  `PAY_ADDRESS_NOT_ALLOWED` (`ADAPTER_ERROR`), hech narsa imzolanmaydi. Fragment `reqId` i yo‘q urinish (Fragment xaridi emas
  yoki buzilgan urinish) yozib olingan payee’ning **hech biriga** imzolanmaydi — xuddi shu HELD (review SA L-1). Yangi env o‘zgaruvchi
  yo‘q. Manbalar: Stars — 2026-11-30 yozuvi `payAddresses.stars` = 2026-12-07 yozuvi `payAddresses.starsGift` (bir akkaunt, SA I-5);
  Premium — 2026-12-07 `payAddresses.premiumGift`.
- **Fragment payee’ni almashtirsa (review SA L-2) — faqat env yetmaydi, kod o‘zgarishi kerak.** Yangi akkaunt ro‘yxatda bo‘lmasa
  REFUSED `PAYEE` + latch (pul ketmaydi). Faqat `FRAGMENT_PAY_ADDRESSES` ga qo‘shilsa, u mahsulotga bog‘lanmagan holda allowlist
  bilangina o‘tadi — shuning uchun live worker build paytida jadvalda yo‘q ro‘yxat manzillari **sonini** WARN qiladi (manzilsiz,
  `fragment-live.ts`, `warnUnrecordedPayees`). To‘g‘ri yo‘l: yangi manzilni `fragment:record` bilan pulsiz yozib olish →
  `fragment-payees.ts` jadvalini yangilash (review bilan) → `FRAGMENT_PAY_ADDRESSES` ni yangilash → deploy → latch’ni qayta ochish
  (`docs/06-FULFILLMENT.md` runbook).
- **Boot tekshiruvi (D-89 SA L-6, 2026-12-08).** Live mainnet worker (`FULFILLMENT_DRY_RUN=false`) `FRAGMENT_PAY_ADDRESSES` da
  ikkala yozib olingan payee bo‘lmasa boot qilmaydi (`ton-env-live.ts`; xabar mahsulot nomini aytadi, masalan
  `the recorded Fragment Telegram Premium payee is required`, manzilni emas). Katalog (DB) o‘qilmaydi: mahsulot boot’dan keyin admin tomonidan sotuvga
  qo‘yilishi mumkin, payee esa mahsulotga bog‘langani uchun ikkalasini ro‘yxatda saqlash boshqa mahsulotga yo‘l ochmaydi. Testnet va
  dry-run bu qoidaga bog‘lanmagan. `deploy/env/worker.env.example` da ikkala manzil tayyor yozilgan.
- **Payload izohi:** op = 0 matnli izoh, 65 bayt, shabloni `Telegram Premium for 3 months ??Ref#<OTHER_REF>`
  (`summary.json` → `linkPayloads.premiumGift`; `??` — recorder ko‘rsatmaydigan ikki belgi, bo‘sh qator). Stars’da:
  `50 Telegram Stars ??Ref#<OTHER_REF>` (50 bayt). Recorder `<OTHER_REF>` ni faqat Ref init `req_id` dan **boshqa** bo‘lganda
  yozadi (`fragment-record-comment.ts`); bayt hisobi ham Ref 24 belgili `req_id` emasligini ko‘rsatadi (Stars’da 5–9, Premium’da
  8–12 belgi). Ya’ni Ref — Fragment’ning o‘z to‘lov ma’lumotnomasi. 2026-12-09 yozuvlarida: 6 oy — `Telegram Premium for 6 months`,
  12 oy — `Telegram Premium for 1 year` (Ref 9 belgi, har init’da yangi). Bog‘lash qoidasi pastda.

### Link’ni buyurtmaga bog‘lash qoidasi (ega qarori, 2026-12-08; D-82 (4)(a) va D-83 (4) dagi «Ref = `req_id`» o‘rniga)

Stars va Premium uchun bir xil. Hammasi imzolashdan **oldin** adapterda (`fragment-payout-link.ts`) tekshiriladi.

1. **Link bizniki:** link aynan bizning init `req_id` imiz bilan so‘raladi va `confirm_params.id` = `req_id`; aks holda SHAPE
   (latch).
2. **To‘lov:** bitta xabar; payee `FRAGMENT_PAY_ADDRESSES` da va boshqa mahsulotning yozib olingan payee’si emas (D-89 SA L-3;
   aks holda REFUSED `PAYEE` + latch); `from` = issiq hamyon
   (aks holda REFUSED `WALLET`); link summasi = init narxi (aks holda REFUSED `AMOUNT_MISMATCH`).
3. **Izoh buyurtmaning mahsulotini aytadi** (`ton/ton-comment.ts`, `fragmentComment`): izohning **to‘liq** shakli yozuvdagidek
   bo‘lishi shart — Stars: `<N> Telegram Stars` + bo‘shliq + bitta `Ref#<ref>`; Premium: `Telegram Premium for <muddat>` +
   bo‘shliq + bitta `Ref#<ref>`, bunda `<muddat>` aynan `3 months`, `6 months` yoki `1 year` (= 12 oy); boshqa hech narsa. Shakl boshqacha yoki boshqa mahsulot — SHAPE (latch: so‘z o‘zgarishi hamma
   buyurtmaga birdek tegadi). Tashqi shakl tanish, lekin `N` buyurtmadagi Stars soni yoki oylar sonidan farq qiladi — shu buyurtma
   REFUSED `UNITS` (HELD + `held` alert, latch yo‘q).
   **Son o‘qilmasa ham shu buyurtma HELD (CR #1 / SA M-1):** tashqi shakl `^.+ Telegram Stars<gap>Ref#<ref>$` yoki
   `^Telegram Premium for .+<gap>Ref#<ref>$` ga mos, lekin son/muddat o‘qilmaydi (masalan NBSP yoki U+202F bilan `1 000`, `1.000`,
   Unicode raqamlar, `for 12 months`, `for 1 years`, `for 2 years`, `for 1 month`) — REFUSED `UNITS` (note
   `PROVIDER_REFUSED_UNITS`), latch yo‘q. Sababi: izohdagi son buyurtmaga bog‘liq; mijoz buyurtmasi adapterni hamma uchun o‘chira
   olmasligi kerak.
   **Yozib olingan (3- va 4-yozuv, 2026-12-09, format 7, pulsiz, TON yuborilmagan):** Premium 12 oy izohi aynan
   `Telegram Premium for 1 year ??Ref#<OTHER_REF>` (63 bayt; `12 months` emas), 6 oy — aynan
   `Telegram Premium for 6 months ??Ref#<OTHER_REF>` (65 bayt), 1000 Stars — `1000 Telegram Stars ??Ref#<OTHER_REF>` (oddiy
   raqamlar, guruhlashsiz). Ikkala yozuvda Ref 9 belgi, aralash registr, `req_id` emas; bir run’dagi ikkinchi Stars init’i boshqa
   Ref oldi (`refRepeat.sameRef = false`): **Ref har init’da yangi**. Qoida (`fragment-comment-rule.ts`) faqat shu uch muddat
   so‘zini o‘qiydi; `for 12 months` hech bir yozuvda yo‘q, shuning uchun u HELD. Fixture: `__fixtures__/fragment-premium-recorded.ts`
   (`RECORDED_PREMIUM_YEAR_*`, `RECORDED_PREMIUM_HALF_*`; summa, muddat, payee yozuvdagidek, Ref sintetik).
   **Qolgan taxmin (yozib olinmagan):** ≥1000 Stars’ning vergul / oddiy bo‘shliq bilan guruhlangan ko‘rinishi (`1,000`, `1 000`)
   ham o‘qiladi (yozuvda oddiy raqamlar keldi). Boshqa ko‘rinishda kelsa, o‘sha buyurtma HELD bo‘ladi, pul ketmaydi.
4. **Ref faqat shakli bo‘yicha:** `Ref#` + `[A-Za-z0-9_-]{4,64}`; `req_id` bilan **solishtirilmaydi**. Ref yo‘q, bo‘sh, xavfsiz
   bo‘lmagan belgili yoki ikkita — SHAPE.
5. **Ref urinishga yoziladi:** `FulfillmentAttempt.request.fragment.ref` (yozilgan ko‘rinishi, keyin zanjirda tranzaksiyani topish
   uchun) va `fragment.refKey` (kichik harfga normallangan, SA L-2) — mavjud JSON maydon, schema o‘zgarmadi. **Bitta Ref = bitta
   buyurtma:** payload hash va `reqId` ga qo‘shimcha uchinchi kalit `refKey` (`ton-duplicate-payload.ts`: advisory lock
   `ggpin:fragment-ref:<refKey>`, boshqa buyurtma urinishida shu `refKey` bo‘lsa HELD `DUPLICATE_PAYLOAD`; katta-kichik harf
   farqi ikki xil Ref hisoblanmaydi). Sababi: Ref endi `req_id` emas, shuning uchun D-82 (4)(a) dagi xavf (boshqa buyurtmaning Ref’i yangi
   `req_id` va boshqa cell ko‘rinishida) faqat shu kalit bilan yopiladi.
6. **Imzo paytida qayta** (`ton-order-sign-checks.ts`, `assertFragmentPayload`): saqlangan payload hash’i imzolanadigan
   payload hash’iga teng (prepare’dagi payload bilan bir xil), izoh hali ham urinishdagi `product`, `quantity`/`months`, `ref`
   (va `refKey`) ni aytadi, hamda **Order qatorining o‘zi** (buyurtma qulfi ostida, SA L-4): mahsulot slug’idan olingan tur va
   `Order.quantity` izoh bilan teng. Mainnet’da Fragment mahsuloti bo‘lmagan slug — hech qachon imzolanmaydi; testnet’da (dry-run)
   simulyator qoidasi bo‘yicha Stars deb o‘qiladi. Buzilsa `PayloadRefMismatchError` (nom saqlangan), rollback, hech narsa yuborilmaydi, oxirgi urinishda
   NEEDS_REVIEW. Dry-run simulyatori ham shu shakldagi izoh, `quantity`/`months`, `ref` (`simref-<orderId>-<attemptNo>`) va
   `refKey` beradi (paritet). Shu tranzaksiyada payee Order mahsulotining o‘ziniki bo‘lishi ham tekshiriladi (D-89 SA L-3):
   boshqa mahsulotning yozib olingan payee’si → HELD `PAY_ADDRESS_NOT_ALLOWED`, hech narsa imzolanmaydi.

- **«Premium allaqachon bor»:** Fragment ikki xil javob beradi.
  - Qidiruvda rad etadi: `{"error":"This account is already subscribed to Telegram Premium."}`. Matnni ega 2026-12-16 da
    `fragment.com/premium/gift` sahifasida ko‘rgan (jonli do‘konda shu holat «tekshirib bo‘lmadi» bo‘lib chiqardi). Parser aynan shu
    jumlani `HAS_PREMIUM` deb o‘qiydi: tekshiruvda `422 RECIPIENT_HAS_PREMIUM`, to‘langan buyurtmada pul ketishidan oldin `FAILED` +
    `REFUND` (D-68 (2)).
  - 2026-12-07 da yozib olingan Premium’li akkaunt esa oddiy `FOUND` qaytargan, init ham o‘tgan: obuna uzayadi deb hisoblanadi —
    **tasdiqlanmagan**. Bunday javob `FOUND` bo‘lib qoladi, `PREMIUM_EXTENDS` qo‘shilmaydi (taxmin qilinmaydi).
  - **Farqi nimada** (norasmiy manba: tginfo.me/managing-telegram-premium-en, 2026-12-16 da o‘qilgan; Telegram buni rasman
    yozmagan): Premium sovg‘a qilingan yoki Fragment’dan olingan bo‘lsa, yangi sovg‘a muddatiga qo‘shiladi → `FOUND`. Egasi uni
    App Store, Google Play yoki @PremiumBot orqali o‘zi olgan bo‘lsa, obuna tugamaguncha sovg‘a qabul qilinmaydi → rad.
- Tekshiruv natija bermasa, worker logida sababi kod bilan yoziladi (`fragment check: no answer (DENIED)`), username va Fragment
  matni yozilmaydi.
- `updatePremiumState` faqat o‘qishi isbotlanmagan (nomi holatni o‘zgartirishni bildirishi
  mumkin), shuning uchun ruxsat ro‘yxatiga **qo‘shilmadi**. Narx manbai sifatida kerak bo‘lsa
  (P6-S4), uning xatti-harakati avval brauzer DevTools’da (pulsiz sahifa ochilganda) kuzatiladi.
- Holder fayli har doim qat’iy matnda yoziladi (10-bo‘lim): holder qiymatlari bu faylda ham, boshqa fayllarda ham qolmasligini
  sanitizer, qat’iy matn va leak-tekshiruv birga ta’minlaydi.

## 7. «Login holatidaman» belgisi (keep-alive uchun, S7)

Vosita sahifadagi nomzod belgilarni yozib oladi (`summary.json` → `pageMarkers`). Qaysi biri
ikki holatni ajratishi yozuvdan keyin tanlanadi.

| Belgi                                                          | Login bor             | Login yo‘q                  | Belgi  |
| -------------------------------------------------------------- | --------------------- | --------------------------- | ------ |
| `tm-menu-tg-account` / `tm-settings-account` (akkaunt menyusi) | bor                   | yo‘q                        | taxmin |
| `logOut` / `js-logout`                                         | bor                   | yo‘q                        | taxmin |
| `js-header-login` / «Log in» tugmasi                           | yo‘q                  | bor                         | taxmin |
| `tm-wallet` / `Wallet.init(` / tonconnect                      | hamyon ulangan bo‘lsa | —                           | taxmin |
| `/api?hash=`                                                   | bor                   | ehtimol bor (login’siz ham) | taxmin |

## 8. Xato holatlari

| Holat                                 | Qanday ko‘rinadi                                                                  | Adapter qarori (reja)                         | Belgi      |
| ------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------- | ---------- |
| `hash` eskirgan                       | `{"error":"Bad request"}`                                                         | sahifani qayta olish, bir marta qayta urinish | taxmin     |
| Sessiya tugagan                       | `{"error":"Session expired"}`/`"Unauthorized"`, yoki sahifada login belgisi yo‘q  | `FragmentSession=DEAD`, alert, zaxira (S7)    | taxmin     |
| Qabul qiluvchi topilmadi              | `error` ichida `No Telegram users found.` (Stars va Premium, ega ekranda ko‘rgan) | `RECIPIENT_NOT_FOUND`                         | 2026-12-16 |
| KYC talab qilinadi                    | `need_verify` yoki maxsus `error`                                                 | HELD + alert                                  | taxmin     |
| Hamyon ulanmagan / `account` mos emas | `getBuyStarsLink` → `error`                                                       | HELD + alert                                  | taxmin     |
| To‘lov usuli almashgan                | javobda `evm` kabi kutilmagan kalit                                               | adapter `DOWN`                                | taxmin     |
| Boshqa host’ga redirect               | `3xx` + `Location`                                                                | to‘xtash                                      | taxmin     |
| JSON emas / Zod’dan o‘tmaydi          | —                                                                                 | adapter `DOWN`, alert (docs/06 4-band)        | taxmin     |

## 9. Ochiq savollar (yozuvdan keyin javob beriladi; plan §7)

1. `recipient` qiymati qancha yashaydi? (`--recipient-age-check`: 10 daqiqadan keyin `init` qayta.)
2. To‘lovdan keyin Fragment holatini so‘rash usuli bormi (Q6)?
3. Fragment to‘lov manzili barqarormi (Q7 allowlist)? `summary.json` → `payAddresses`.
4. Narxni so‘rovsiz olish mumkinmi (init `amount` yoki sahifa)?
5. `getBuyStarsLink` uchun `account`/`device` majburiymi?
6. KYC talabi bormi?

## 10. Yozib olish vositasi (`fragment:record`, S0b + P6-S0a)

- Fayllar: `apps/worker/src/cli/fragment-record*.ts`; sanitizer —
  `apps/worker/src/adapters/fragment/fixture-sanitizer.ts` (+ `sanitizer-rules.ts`,
  `secret-forms.ts`, `payload-scan.ts`); leak-tekshiruv — `leak-check.ts` + `leak-probes.ts` +
  `leak-views.ts`. Ma’lum sirlar bo‘yicha probe’lar va dekodlash sanitizer naqshlarini
  ishlatmaydi (mustaqil); noma’lum qiymatning umumiy shakllari (cookie juftligi, API hash, base64
  rasm, telefon) esa `secret-shapes.ts` da, ikkala qatlam uchun BIR XIL — bu qism mustaqil ikkinchi
  fikr emas.
- Faqat ega o‘z kompyuterida ishga tushiradi. Rad etiladi (exit 2, hech narsa o‘qilmaydi):
  `NODE_ENV=production`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, bo‘sh bo‘lmagan `NODE_OPTIONS`,
  `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `NODE_DEBUG`, `NODE_USE_ENV_PROXY`, `HTTP_PROXY`,
  `HTTPS_PROXY`, `ALL_PROXY` (kichik harfli shakllari ham), hamda `node` ning har qanday buyruq
  qatori opsiyasi (`node --inspect …`, `process.execArgv` bo‘sh emas). **Cheklov:** `NODE_OPTIONS` tekshiruvi Node
  `--require`/`--import` preload’laridan KEYIN ishlaydi — preload kod bu tekshiruvdan oldin
  bajarilib bo‘ladi; shuning uchun vositani faqat toza terminalda ishga tushiring. `.env`
  o‘qilmaydi. TON kutubxonasi, imzo yoki yuborish kodi yo‘q. Ruxsat ro‘yxatida aynan oltita metod:
  `searchStarsRecipient`, `initBuyStarsRequest`, `getBuyStarsLink`, `searchPremiumGiftRecipient`,
  `initGiftPremiumRequest`, `getGiftPremiumLink`. `init*` va `get*Link` — faqat
  `--confirm-no-payment` bilan; bu ikki qatlamda tekshiriladi: qadamlar oqimi ularni o‘tkazib
  yuboradi, client esa tasdiqsiz run’da ularni so‘rov yuborilmasdan rad etadi.
  `updatePremiumState` ro‘yxatda yo‘q (6-bo‘lim). Sahifalar: `GET /stars/buy`, `GET /premium/gift`
  (cookie bilan) va cookie’siz `GET /stars/buy`. npm orqali ishga tushirilsa (`npm_lifecycle_event` bor), stderr’ga
  qiymatsiz ogohlantirish chiqadi: npm buyruq qatorini konsolga va o‘z log fayliga yozadi.
- Majburiy bayroqlar: `--cookies`, `--username`, `--telegram-id` (har doim; id faqat yashirish
  uchun). `--confirm-no-payment` bilan yana `--wallet <manzil>` (egasining hamyoni), kamida
  bitta `--name "<ko‘rinadigan ism>"` (takrorlanadi; `--redact` qatori uning o‘rnini bosmaydi)
  hamda `--phone <raqam>` (takrorlanadi) yoki `--redact` faylidagi telefon qatori majburiy, aks
  holda exit 2. Yozuv oxirida birorta ism ma’lum bo‘lmasa (`nothing staged: no display name is
known`), `--name` lardan birortasi ham javoblarda uchramasa (`nothing staged: name not found in
responses`) yoki biror `--name` ning so‘zlari (≥3 belgi) qisman topilsa (`nothing staged: name N
partly found` — N tartib raqami, qiymat chiqmaydi; odatda imlo xatosi), staging’ga hech narsa
  yozilmaydi, exit 1. Apostrof shakllari (`'`, `` ` ``, `´`, `‘`, `’`, `ʹ`, `ʻ`, `ʼ`, `ꞌ`) bir xil
  hisoblanadi. Sahifada API `hash` topilmasa (`stopped early: no api hash`), sahifa fayllari
  staging’ga yozilmaydi (`withheld: <fayl> (no api hash)`), faqat `summary.json`, exit 1.
  `/premium/gift` sahifasida hash topilmasa — faqat shu sahifa fayli ushlab qolinadi
  (`withheld: page-premium-gift.json (no api hash)`), Premium API qadamlari o‘tkazib yuboriladi,
  Stars fayllari yoziladi, exit 1.
  `--ton-connect <fayl>` faqat bosh sessiya ko‘rsatmasi bilan.
- **`--premium-holder <username>`** (ixtiyoriy, Q10): Premium’i BOR, rozilik bergan akkaunt
  uchun bitta qo‘shimcha `searchPremiumGiftRecipient` (`months=3`). Bayroqsiz egadan boshqa
  hech kim qidirilmaydi. U bilan kamida bitta `--premium-holder-name "<ko‘rinadigan ism>"`
  (takrorlanadi) majburiy; ega o‘zi holder bo‘la olmaydi; xatolar exit 2. Holder’ning username’i,
  `--premium-holder-name` qiymatlari, javobdagi ismi, rasmi va `recipient` qiymati HAMMA
  fayllarda (sanitizer va leak-tekshiruv orqali, har shaklda) yashiriladi; konsolga chiqmaydi.
  Holder ismlari egasining ismi o‘rnini bosmaydi (`no display name is known` tekshiruvi faqat
  egasi tomonida). Holder javobida biror ismning so‘zlari qisman bor (`nothing staged: premium
holder name N partly found`) → staging’ga hech narsa yozilmaydi, exit 1 (odatda imlo xatosi).
- **`--gift-recipient <username>`** (ixtiyoriy, 2026-11-30): sotib olish so‘rovi va to‘lov havolasi
  TAVSIFINI egasining o‘ziga emas, **rozilik bergan BOSHQA akkauntga** yozadi. Sabab: 1-yozuvda
  (2026-11-30) `initGiftPremiumRequest` egasining O‘Z akkauntiga `{"error":"Access denied"}`
  qaytardi (akkauntda Premium yo‘q). 2-yozuvda (2026-12-07) boshqa akkauntga ham shu javob keldi;
  brauzer DevTools’da fragment.com sahifasi init’ga `payment_method=ton` ham yuborishi va so‘rov
  yaratilishi ko‘rindi — rad etish sababi shu maydon yo‘qligi (tuzatildi; «o‘ziga sovg‘a taqiqlangan»
  gipotezasi tasdiqlanmagan, ehtimoli past). Bundan tashqari,
  ishlab chiqarishda esa Stars ham, Premium ham boshqa foydalanuvchiga ketadi (`myself=false`).
  Egasi qarori (2026-11-30): rozilik bergan akkaunt bilan, pulsiz qayta yoziladi.
  - Qoidalar: kamida bitta `--gift-recipient-name "<ko‘rinadigan ism>"` (takrorlanadi, har biri
    ≥ 3 belgi) majburiy; `--confirm-no-payment` siz, `--username` bilan bir xil (katta-kichik harf
    va `@` hisobga olinmaydi) yoki username shaklida bo‘lmasa — exit 2, hech qanday so‘rov
    ketmaydi; `--premium-holder` bilan bir akkaunt bo‘lishi mumkin.
  - Qadamlar: egasining ikki qidiruvi (`search-stars-recipient`, `search-premium-recipient`)
    avvalgidek qoladi (login va `myself` shaklini isbotlaydi). Stars: `search-stars-gift-recipient`
    (`searchStarsRecipient`, `quantity=''`) → `init-buy-stars-gift` (`initBuyStarsRequest`, topilgan
    `recipient`, `quantity=50`, `payment_method=ton`) → `get-buy-stars-gift-link` (`getBuyStarsLink`).
    Premium: `search-premium-gift-recipient` (`searchPremiumGiftRecipient`, `months=3`) →
    `init-gift-premium-gift` (`initGiftPremiumRequest`, topilgan `recipient`, `months=3`,
    `payment_method=ton`) → `get-gift-premium-gift-link`
    (`getGiftPremiumLink`). Egasining o‘ziga `init-buy-stars`/`get-buy-stars-link` va
    `init-gift-premium`/`get-gift-premium-link` bu holatda yurgizilmaydi (`skipped`, stdout’da
    `--gift-recipient given`; o‘ziga Stars 1-yozuvda bor).
  - Qidiruvda `recipient` yoki init’da `req_id` bo‘lmasa keyingi qadamlar `skipped` (izoh bilan),
    taxmin qilinmaydi. Har link javobida jo‘natuvchi hamyon (`from`) egasining sirlari qatoriga
    qo‘shiladi va faqat aniq bitta xabar (Fragment pay address) saqlanadi; aks holda
    `stopped early: the stars gift link response does not hold exactly one message` (yoki
    `premium gift`), exit 1.
  - Gift recipient’ning username’i, `--gift-recipient-name` qiymatlari, javobdagi ismi, rasmi va
    `recipient` qiymati HAMMA fayllarda yashiriladi va leak-tekshiruvdan o‘tadi; konsolga
    chiqmaydi; uning ismlari egasining ismi o‘rnini bosmaydi. Gift qidiruvlarida biror ism qisman
    bor (`nothing staged: gift recipient name N partly found`) → staging’ga hech narsa yozilmaydi,
    exit 1.
  - `summary.json` `format: 5`: gift run’da `payAddresses`/`linkPayloads` ga `starsGift`,
    `premiumGift`, `names` ga `giftRecipientSearched`, `giftRecipientCovered` qo‘shiladi;
    bayroqsiz run’da bu kalitlar yo‘q va xatti-harakat o‘zgarmagan.
  - `--recipient-age-check` bilan birga berilmaydi: exit 2
    (`--recipient-age-check cannot be used with --gift-recipient`), hech qanday so‘rov ketmaydi
    (2-yozuvga age check kerak emas; u egasining o‘z `init` ini qayta yurgizadi).
  - **`--gift-stars <N>` va `--gift-months <3|6|12>`** (ixtiyoriy, 2026-12-08; faqat `--gift-recipient` bilan, aks holda
    exit 2 `--gift-stars and --gift-months need --gift-recipient`): `init-buy-stars-gift` dagi `quantity` (standart 50,
    50..1000000 butun son, aks holda exit 2) va Premium gift qidiruvi hamda init’idagi `months` (standart 3; 3, 6 yoki 12,
    aks holda exit 2). Maqsad: 1000+ Stars va 6/12 oylik Premium link izohi shaklini (6-bo‘limdagi taxminlar) pulsiz
    yozib olish. Egasining o‘z qadamlari (50 Stars, 3 oy) o‘zgarmaydi. Pul qoidalari o‘zgarmagan: `--confirm-no-payment`
    majburiy, ruxsat ro‘yxati o‘sha 6 metod, hech narsa imzolanmaydi va yuborilmaydi.
  - **Format 7** (2026-12-08): gift run’da `summary.gift = { stars, months }` (so‘ralgan son va oy); `linkPayloads[].comment`
    da oraliq va guruh ajratgichlari `?` emas, code point ko‘rinishida: TAB, LF, CR, `,`, NBSP, FIGURE SPACE, THIN SPACE,
    NARROW NBSP → `<U+0009>`, `<U+000A>`, `<U+000D>`, `<U+002C>`, `<U+00A0>`, `<U+2007>`, `<U+2009>`, `<U+202F>`
    (masalan `50 Telegram Stars <U+000A><U+000A>Ref#<OTHER_REF>`, `1<U+202F>000 Telegram Stars …`). Oddiy bo‘shliq va
    `.` avvalgidek o‘zi yoziladi; raqamlar (`<N>`) ochiq; boshqa belgi (harf, Unicode raqam, ko‘rinmas belgi) — `?`. Har payload yonida `ref`: `refLength`, `refCharset` va `commentParse` (`fragment-record-ref.ts`) — Ref’ning o‘zi ham, undan olingan hash ham hech qayerga yozilmaydi (SA L-7: Ref bir necha belgi, qisqa hash’dan ham tiklanadi). **`--ref-repeat-check`** (ixtiyoriy, faqat `--gift-recipient` bilan, aks holda exit 2): gift Stars uchun `init → link` ni ikkinchi marta bajaradi (`init-buy-stars-gift-repeat`, `get-buy-stars-gift-link-repeat`; yangi `req_id`, pulsiz, ikkalasi gift xarid qadami sifatida qat’iy matnda) va ikkala Ref’ni faqat xotirada solishtiradi; summary’da faqat `refRepeat: { sameRef, sameRefKey, sameReqId }` (boolean). Link’lardan birida aynan bitta Ref bo‘lmasa `refRepeat` yozilmaydi (stdout’da izoh). Allowlist va `--confirm-no-payment` o‘zgarmagan.
- **Qat’iy matn (strict text; P6-S0a tuzatish raundi, CR F1/F3, SA F1/F2/F7).** Ism faqat qisman
  berilsa (masalan faqat ism), javobdagi familiya, otasining ismi, taxallus yoki boshqa yozuvdagi
  shakl hech qanday berilgan qiymatga mos kelmaydi va sanitizer uni bilmaydi. Shuning uchun javobdagi
  satr o‘z qiymati bilan faqat ikki holatda yoziladi:
  - **(a)** javobdan `found.name` o‘qilgan, unda kamida bitta so‘z bor va uning HAR so‘zi (har
    uzunlikda; NFC, katta-kichik harf va apostrof shakllari bir xil) berilgan ismlar so‘zlari ichida
    bor — vosita to‘liq ismni biladi. So‘zsiz `found.name` (faqat emoji) qoplanmagan hisoblanadi;
  - **(b)** satr «oddiy»: sanitizer’dan keyin NFC qilinib, ko‘rinmas `\p{Cf}` belgilar (zero-width)
    olib tashlangach, yopiq ro‘yxatdagi placeholder’lar (`<REDACTED:kind>` va `<REDACTED:key#N>`;
    `<REDACTED:Qosimova>` kabi uydirma placeholder emas) chiqarib qolganda, harfi bor HAR token
    (so‘z ichidagi apostrof shakllari va `\p{M}` harf hisoblanadi: `Ro'za` bitta so‘z) lug‘atda
    bo‘lsa. Lug‘at: `already`, `has`, `have`, `telegram`, `premium`, `stars`, `account`, `user`,
    `users`, `not`, `found`, `gift`, `subscription`, `this`, `the`, `and`, `for`, `cannot`, `can`,
    `you`, `with`, `month`, `months`, `invalid`, `recipient`, `username`, `error`, hamda 1–2 harfli
    `a`, `an`, `is`, `in`, `of`, `to`, `on`, `no`, `or`, `by`, `at`, `it`, `ok` (ikkala ro‘yxat
    testda qotirilgan). Harf va raqam aralash token (`Q0s1m0va`), CJK harfli token va kodlangan
    belgi (`&#…;`, `&#x…;`, `&name;`, `%XX`, `\uXXXX`, `\xXX`) bor satr hech qachon oddiy emas.
    Lug‘at so‘ziga teng ism (masalan `Can`) bu qoida bilan ushlanmaydi — buni (a) va sanitizer
    yopadi.
  - Aks holda satr `<REDACTED:secret>` bo‘ladi, kalit qoladi. Oddiy identifikator bo‘lmagan kalit
    (`^[a-z_][A-Za-z0-9_]{0,40}$` ga mos kelmaydigan: bo‘shliqli, bosh harf bilan boshlanadigan,
    kirill) `<REDACTED:key#N>` bo‘ladi (N — fayl ichidagi tartib). HTML yoki matn javobi butunlay
    bitta `<REDACTED:secret>`. Bunday fayl `response.strictText: true` bilan belgilanadi.
  - **Holder javobi** (uchinchi shaxs) — (a) bajarilsa ham HAR DOIM qat’iy matnda. Unda yana ≥5
    raqamli qator (bo‘shliq, nuqta, vergul yoki tire bilan ajratilgan bo‘lsa ham: `712-345-6789`)
    bor har satr `<REDACTED:secret>`, moduli ≥ 10000 bo‘lgan har son `0`.
  - **Gift recipient qidiruvlari** (`search-stars-gift-recipient`,
    `search-premium-gift-recipient`) — holder javobi kabi HAR DOIM qat’iy matnda, ≥5 raqam qoidasi
    bilan. **Gift init fayllari** (`init-buy-stars-gift`, `init-gift-premium-gift`) ham ism
    qoplangan bo‘lsa-da HAR DOIM qat’iy matnda, ≥5 raqam qoidasi bilan (SA L-1: erkin matnda
    uchinchi shaxsning noma’lum raqami bo‘lishi mumkin); shuning uchun gift run odatda
    `withheld: init-*-gift.json values (N not plain text; strict)` va **exit 1** bilan tugaydi —
    bu kutilgan holat. **Gift link fayllari** (`get-*-gift-link`) — (a) gift recipient
    uchun bajarilmasa (gift qidiruvlaridan `found.name` o‘qilmadi yoki unda `--gift-recipient-name`
    larda yo‘q so‘z bor; `giftRecipientCovered: false`) qat’iy matnda:
    `withheld: <fayl> values (<N> gift recipient name not covered by --gift-recipient-name; strict)`,
    exit 1. Init javobidagi `content`/`button` HTML’ida qabul qiluvchining ismi bor (1-yozuv shakli).
  - **Egasining qidiruvlari** (`search-stars-recipient`, `search-premium-recipient`) — (a)
    bajarilsa ham HAR DOIM qat’iy matnda: `error` va boshqa erkin matnda otasining ismi yoki
    taxallus bo‘lishi mumkin, u hech bir `--name` da yo‘q.
  - **Egasining fayllari** — (a) egasi uchun bajarilmasa (`search-stars-recipient` /
    `search-premium-recipient` javobidan `found.name` o‘qilmadi yoki unda `--name` larda yo‘q so‘z
    bor), HAMMA fayllar, sahifalar ham (sahifa sarlavhasida ism bo‘lishi mumkin), qat’iy matnda
    yoziladi.
  - Biror qiymat ushlansa stdout’da `withheld: <fayl> values (<N> not plain text; strict)` (holder
    yoki egasining qidiruvi, ega ismi qoplangan bo‘lsa) yoki
    `withheld: <fayl> values (<N> owner name not covered by --name; strict)`, exit 1. Ismsiz
    umumiy matn (masalan «This account already has Telegram Premium») o‘zgarishsiz saqlanadi.
  - Qisman berilgan ism uchun eski tekshiruvlar ham qoladi: `name N partly found` va
    `premium holder name N partly found` (yuqorida).
- **Vosita repoga umuman yozmaydi va undan o‘qimaydi.** Ikki papka, ikkalasi ham bo‘sh (yoki
  yangi) va bir-birining ichida emas; har tekshiruv HAQIQIY yo‘lda (junction/symlink ochilgan,
  eng yaqin mavjud ota-papka orqali) ishlaydi va `mkdir` dan keyin qayta tekshiriladi:
  - `--out` — xom javoblar (standart `~/Desktop/ggpin-secrets/fragment-raw/<vaqt>`);
  - `--fixtures` — staging: tozalangan nusxalar (standart
    `~/Desktop/ggpin-fixtures-staging/<vaqt>`, **`ggpin-secrets` dan tashqarida**: bosh sessiya
    uni o‘qiydi, `ggpin-secrets` ni esa hech qachon o‘qimaydi; staging `ggpin-secrets` ichida
    bo‘lsa — rad etiladi).
  - `--out`, `--fixtures`, `--cookies`, `--redact`, `--ton-connect` uchun rad etiladi (exit 2):
    git repo ichidagi yo‘l, UNC/qurilma yo‘li (`\\server\...`, `\\?\...`), OneDrive (yo‘lda
    `OneDrive...` segmenti yoki `%OneDrive%`/`%OneDriveConsumer%`/`%OneDriveCommercial%` ichida),
    nuqta yoki bo‘shliq bilan tugaydigan papka nomi.
- Butun sahifa/matn AVVAL to‘liq tozalanadi, keyin undan parcha olinadi: HTML’dan staging’ga faqat
  parcha (`bodyKind: "html-excerpt"`, `pageTitle`, `apiUrl` qatori, login marker’lari atrofidagi
  qisqa bo‘laklar, chetlari bo‘shliq/`<>"'` gacha qirqilgan), matn javobi — birinchi 2000 belgi.
  To‘liq tozalangan sahifa ham leak-tekshiruvdan o‘tadi; u yiqilsa parcha ham yozilmaydi. To‘liq
  xom sahifa faqat `--out` da.
- Har fayl yozishdan oldin mustaqil leak-tekshiruvdan o‘tadi: matn URL-decode (bir necha qavat),
  HTML-entity, JSON-unescape, `+` → bo‘shliq, NFKC/NFC/NFD, teg va ko‘rinmas belgilarsiz
  ko‘rinishlar, ≥8 belgili base64 bo‘laklari (bayt darajasida qayta ochiladi) bo‘yicha ochiladi;
  ism so‘zlari, username, id va telefon (raqamlar orasida 3 tagacha boshqa belgi bilan),
  cookie/hash/recipient’ning ≥12 belgili bo‘laklari va `decodeURIComponent` shakli, hamyon
  shakllari (har 10 belgili oyna, oxirgi 8 belgi, `boshi4…oxiri4`/`...`), har o‘rindagi 48 belgili
  oynadagi begona TON manzili, uzun hex va hisob hash’i (har bit siljishida) qidiriladi. Topilsa
  fayl yozilmaydi: stdout’da `withheld: <fayl> (leak check: <qoida nomlari>)`, exit 1.
- Saqlanadigan manzillar — faqat `getBuyStarsLink` va `getGiftPremiumLink` javobidagi Fragment
  to‘lov manzili, aynan berilgan yozilishida va faqat javobda AYNAN BITTA xabar bo‘lsa (aks holda
  yozuv to‘xtaydi, exit 1; Premium’da `stopped early: the premium link response does not hold
exactly one message`); `summary.json` → `payAddresses.stars` / `payAddresses.premium` alohida;
  egasining hisobiga teng manzil saqlanmaydi — **faqat to‘g‘ri `--wallet` berilsa**: boshqa hamyon
  berilsa, Fragment’ga ulangan haqiqiy hamyon yagona xabar manzili sifatida saqlanib qolishi
  mumkin (auditdagi KEEP1 sharti).
- Placeholder’lar (yopiq ro‘yxat): `<REDACTED:cookie|hash|name|username|photo|photo-url|photo-data|recipient|address|wallet|tg_id|phone|secret|payload|token|email|kyc>`;
  JSON’dagi raqamli Telegram id / telefon → `0`. `id`, `*_id` yoki camelCase `*Id` (`peerId`,
  `chatId`) kaliti ostidagi ≥5 xonali son → `0` (faqat raqamdan iborat satr → `"0"`), matndagi
  `"id": …` / `"peer_id": …` / `"peerId": …` ham (SA F3, R6);
  ochiq qoladigan yagona kalit — `req_id`: Fragment’ning o‘z so‘rov id’si, ortida akkaunt yo‘q,
  adapter testlariga haqiqiy shakli kerak. `payload` kaliti (katta-kichik harfidan qat’i nazar)
  ostidagi qiymat (P6-S0a, fail-closed): JSON’da bo‘sh bo‘lmagan satr → `<REDACTED:payload>`, son →
  `0`, obyekt yoki massiv → butunlay `<REDACTED:payload>`; `""` va `null` qoladi. Sahifa/matnda
  qo‘sh, bitta, qo‘shtirnoqsiz, JSON-escape’li (`\"payload\"`), entity’li (`&quot;payload&quot;`)
  yoki foiz-kodli (`payload%22%3A…`) kalitdan keyin `:` yoki `=` (`payload=…`,
  `"Payload" = "…"`) bilan kelgan satr, obyekt, massiv yoki ≥8 belgili yalang‘och qiymat ham
  `<REDACTED:payload>` (oxiri topilmasa — matn oxirigacha). Leak-tekshiruv shu shakllarda
  placeholder’dan boshqa bo‘sh bo‘lmagan qiymatni, obyekt yoki massivni sizish deb biladi. Kalitsiz matndagi BOC ham doim `<REDACTED:payload>`;
  kaliti noma’lum uzun tasodifiy qiymat va saqlanmagan har qanday ≥32 belgili hex →
  `<REDACTED:token>`; qisqartirilgan manzil (`UQAB…wxyz`, `UQAB … wxyz`, `UQABcd***uvwxyz`) →
  `<REDACTED:address>`; telefon shakllari (`+…`, `998…`, `8 916 …`, `90 123 45 67`,
  `90-123-45-67`, `(90) 123-45-67`, `90 1234567`, `90.123.45.67`, telefon so‘zidan keyin yoki
  elementda yolg‘iz turgan `901234567`; operator kodlari 9x, 33, 88, 77, 20, 50, 55) →
  `<REDACTED:phone>`. Kontekstsiz matn ichidagi yalang‘och 9 raqam (`id`, summa) telefon deb
  hisoblanmaydi — egasining raqami esa `--phone` orqali har shaklda yashiriladi. Cookie (`stel_x:
v`, `{'stel_x':'v'}`, `["stel_x","v"]`, `name=stel_x&value=v`, `&equals;` va h.k.), hash
  (`apiHash=`, `api_hash:`, `"hash":"h"`, `data-hash=`, `/api/hash/h`) va har qanday `data:…;base64,`
  (qatorlarga bo‘lingan bo‘lsa ham) noma’lum qiymat bilan ham yashiriladi.
- Staging fayllari (tartibda): `page-logged-in.json`, `search-stars-recipient.json`,
  `init-buy-stars.json`, `get-buy-stars-link.json`, `page-premium-gift.json`,
  `search-premium-recipient.json`, `search-premium-holder.json` (faqat `--premium-holder` bilan),
  `init-gift-premium.json`, `get-gift-premium-link.json`, `page-logged-out.json`,
  `init-buy-stars-after-10min.json` (ixtiyoriy), `summary.json`.
- `summary.json` `format: 4`: `tonSent: false`, `skipped`, `stoppedBy`, `apiHash`,
  `premiumApiHash` (`{found, sameAsStars}` yoki sahifaga yetilmagan bo‘lsa `null`),
  `pageMarkers` (`loggedIn`, `premiumGift`, `loggedOut`), `payAddresses: {stars, premium}`,
  `linkPayloads: {stars, premium}` (har payload uchun faqat bayt soni va BOC belgisi),
  `names: {ownerCovered, holderSearched, holderCovered}` (qat’iy matn qoidasi (a) natijasi).
  3-format’dan farqi: `payAddresses` va `linkPayloads` endi mahsulot bo‘yicha obyekt.
- Production image’da yo‘q: `apps/worker/Dockerfile` `dist/cli/fragment-record*` va
  `dist/config/fragment-record-env.*` ni o‘chiradi va iz qolsa build’ni yiqitadi.

- **Format 6 (2026-12-02, egasi Q-2/Q-4/Q-5).** `summary.json` → `linkPayloads[].comment`: link payload’ining op = 0 izohi, request id o‘rnida `Ref#<REQ_ID>` (init’dagidan boshqa id — `Ref#<OTHER_REF>`); qolgan qism sanitizer va leak-tekshiruvdan o‘tadi. Dekoder vositaning o‘zida (TON kutubxonasisiz, `fragment-record-comment.ts`). `--recipient-age-check` endi 10 daqiqadan keyin qidiruvni ham takrorlaydi (`search-stars-recipient-after-10min.json`) va `summary.recipientStable` (bir xil `recipient`mi) yozadi. **`--not-found-check`** (ixtiyoriy): tasodifiy, hech kimga tegishli bo‘lmagan username (`nf` + 22 belgi) bilan bitta `searchStarsRecipient` — topilmagan javob shakli (`search-stars-not-found.json`). Pul yubormaydi.

## 11. Ega uchun yo‘riqnoma

**Chatga (yoki boshqa joyga) hech qachon yozilmaydi:** cookie qiymatlari, username, Telegram id,
hamyon manzili (to‘liq yoki bir qismi), ism, telefon raqami, buyruqning o‘zi va stdout’ning
boshqa qatorlari. Chatga **faqat** shular yoziladi: `withheld:`, `stopped early:` va
`nothing staged` bilan boshlanadigan qatorlar hamda exit kodi (`$LASTEXITCODE`).

Bitta run Stars (S0b) va Premium (P6-S0a) fixture’larini birga yozadi; alohida Premium run
kerak emas.

1. Sinov hamyonida yozuv paytida **0 TON**. Tonkeeper biror so‘rov chiqarsa → **Decline**.
2. Brauzer profili kengaytmalarsiz. `ggpin-secrets` va staging OneDrive’ga sinxron qilinmaydi;
   `fragment-raw` AI kengaytmali muharrirda ochilmaydi. Toza PowerShell oynasi (proxy va
   `NODE_*` o‘zgaruvchilarsiz).
3. **Ishchi akkaunt (D-58):** Fragment va bank xabarlari uchun BITTA ishchi Telegram akkaunti
   ishlatiladi; quyidagi `--username`, `--telegram-id`, `--phone` va `--name` — shu ishchi
   akkauntniki. fragment.com’ga brauzerda **Telegram orqali** kiring (Log in → Telegram) va
   Tonkeeper hamyonini ulang (o‘sha 0 TON li hamyon). Ishchi akkauntga **yangi qurilma ulanmaydi**
   (Telegram Desktop, boshqa telefon, QR-login yo‘q): yangi qurilma bank-feed himoyasini ishga
   tushirib, barcha kartalarda avtomatik yozishni to‘xtatadi. Kirishni **faqat mavjud telefondagi**
   Telegram’da tasdiqlang. S0b’dan keyin Telegram → Settings → Privacy and Security → Active
   Websites ro‘yxatida fragment.com qoladi — bu kutilgan holat (S7 shu sessiyadan foydalanadi).
4. **Cookie nusxalashdan OLDIN** Windows’da bulutli clipboard sinxronini o‘chiring (Settings →
   System → Clipboard → «Sync across devices» — Off), aks holda cookie boshqa qurilmalarga va
   bulutga ketadi. Keyin cookie olish: DevTools (F12) → Network → sahifani yangilang →
   `stars/buy` so‘rovi → Request Headers → `cookie` → o‘ng tugma → **Copy value**.
5. Cookie faylini yozish:
   `Get-Clipboard -Raw | Set-Content -NoNewline $env:USERPROFILE\Desktop\ggpin-secrets\fragment-cookies.txt`.
   Fayl yozilgach clipboard’ni darhol tozalang: `Set-Clipboard -Value ' '`, keyin Win+V →
   «Clear all».
6. Repo ildiziga o‘ting va build qiling (`@repo/shared` va `@repo/db` ham dist bilan quriladi):
   ```
   cd $env:USERPROFILE\Desktop\ggpin-platform
   npx turbo run build --filter=worker
   ```
7. Ishga tushirish — **npm’siz**, repo ildizidan (npm buyruq qatorini konsolga va
   `%LocalAppData%\npm-cache\_logs` dagi log fayliga yozadi). **Buyruqni Claude Code’da `!` bilan
   yurgizmang**: buyruq qatori ham, stdout ham suhbatga (va uning log’iga) tushadi — faqat alohida
   PowerShell oynasida. Buyruqdan OLDIN shu oynada tarix yozishni o‘chiring:
   `Set-PSReadLineOption -HistorySaveStyle SaveNothing`.
   ```
   node apps\worker\dist\cli\fragment-record.js --cookies $env:USERPROFILE\Desktop\ggpin-secrets\fragment-cookies.txt --username <username> --telegram-id <id> --confirm-no-payment --wallet <manzil> --phone <raqam> --name "<to‘liq ism>" --name "<ism>" --name "<familiya>" [--premium-holder <holder username> --premium-holder-name "<holder to‘liq ismi>" --premium-holder-name "<ism>" --premium-holder-name "<familiya>"] [--gift-recipient <sherik username> --gift-recipient-name "<sherik to‘liq ismi>" --gift-recipient-name "<ism>" --gift-recipient-name "<familiya>"] [--redact $env:USERPROFILE\Desktop\ggpin-secrets\redact.txt] [--recipient-age-check]
   ```
   - Premium qadamlari (`/premium/gift` sahifasi, o‘z username’ingiz bo‘yicha 3 oylik qidiruv,
     `--confirm-no-payment` bilan 3 oylik sovg‘a so‘rovi va to‘lov havolasi TAVSIFI) har run’da
     avtomatik bajariladi; alohida bayroq yo‘q. Hech narsa imzolanmaydi va yuborilmaydi.
   - `--premium-holder` (ixtiyoriy, lekin Q1 javobi uchun juda foydali): Premium’i **allaqachon
     bor** va bunga **rozilik bergan** tanish/sherikning username’i, `@` siz. U bilan
     `--premium-holder-name` majburiy: uning Telegram profilidagi ismi **aynan nusxalab** —
     to‘liq ism, ism va familiya alohida (o‘zingizning `--name` kabi). Uning akkauntiga hech qanday
     so‘rov ketmaydi, faqat Fragment’da bitta qidiruv; sovg‘a so‘rovi unga yaratilmaydi.
   - `--gift-recipient` (2-yozuv uchun): bunga **rozilik bergan** sherikning username’i, `@` siz.
     Fragment’da unga 50 Stars va 3 oylik Premium uchun so‘rov va to‘lov havolasi TAVSIFI
     yaratiladi — **hech narsa to‘lanmaydi, imzolanmaydi, yuborilmaydi**. Uning akkauntiga vosita
     hech qanday so‘rov yubormaydi. `--gift-recipient-name` majburiy — holder ismi kabi profil ismi
     aynan nusxalanadi (to‘liq ism, ism, familiya alohida).
     `nothing staged: gift recipient name N partly found` → N-chi ismni qayta nusxalang.
     `withheld: <fayl> values (N gift recipient name not covered by --gift-recipient-name; strict)`
     → Fragment ko‘rsatgan ismda berilmagan so‘z bor: to‘liq ismni qo‘shib, qayta ishga tushiring.
     `withheld: init-buy-stars-gift.json values (N not plain text; strict)` (va Premium init) va exit 1
     — kutilgan holat, qayta ishga tushirish shart emas. `--recipient-age-check` bilan birga bermang
     (exit 2).
   - **Katta son va uzun muddat izohi (3-yozuv, 2026-12-08).** 1000 Stars va 12 oylik Premium link izohini pulsiz yozib olish
     uchun yuqoridagi buyruqqa `--gift-stars 1000 --gift-months 12` qo‘shing (faqat `--gift-recipient` bilan). Misol:

     ```powershell
     node apps\worker\dist\cli\fragment-record.js --cookies $env:USERPROFILE\Desktop\ggpin-secrets\fragment-cookies.txt --username <username> --telegram-id <id> --confirm-no-payment --wallet <manzil> --phone <raqam> --name "<to‘liq ism>" --name "<ism>" --name "<familiya>" --gift-recipient <sherik username> --gift-recipient-name "<sherik to‘liq ismi>" --gift-recipient-name "<ism>" --gift-recipient-name "<familiya>" --gift-stars 1000 --gift-months 12
     ```

     Fragment’da sherik uchun 1000 Stars va 12 oylik Premium so‘rovi hamda to‘lov havolasi TAVSIFI yaratiladi —
     **hech narsa to‘lanmaydi**. Natija: `summary.json` → `gift: { "stars": 1000, "months": 12 }` va
     `linkPayloads.starsGift[].comment` / `premiumGift[].comment` (masalan `1<U+202F>000 Telegram Stars <U+000A><U+000A>Ref#<OTHER_REF>`).
     Shu ikki izoh bosh sessiyaga yuboriladi — 6-bo‘limdagi «≥1000 Stars» va «6/12 oy» taxminlari shu bilan tekshiriladi.
     6 oy uchun ham alohida ishga tushirish mumkin: `--gift-months 6`.
     **Bajarildi (2026-12-09):** 3-yozuv `2026-12-09T17-30-44-985Z` (`--gift-stars 1000 --gift-months 12 --ref-repeat-check`)
     va 4-yozuv `2026-12-09T17-34-49-525Z` (`--gift-months 6`), ikkalasi format 7, `tonSent: false`. Natija: 1000 Stars —
     oddiy raqamlar (`1000 Telegram Stars`, commentParse STARS/1000); 12 oy — `Telegram Premium for 1 year` (vosita o‘sha
     paytda units null dedi; qoida tuzatildi, endi 12); 6 oy — `Telegram Premium for 6 months` (PREMIUM/6); ikkala run’da
     `refRepeat.sameRef = false` — Ref har init’da yangi. Batafsil — 6-bo‘lim, 3-band.

   - **Ref har init’da yangimi (2026-12-08).** Yuqoridagi 3-yozuv buyrug‘ining (`--gift-stars 1000 --gift-months 12`)
     oxiriga `--ref-repeat-check` qo‘shing, ya’ni `... --gift-stars 1000 --gift-months 12 --ref-repeat-check` (faqat
     `--gift-recipient` bilan). Vosita gift Stars uchun so‘rov va to‘lov havolasi TAVSIFINI bitta run ichida ikki marta oladi
     (ikkinchisi yangi `req_id` bilan, **hech narsa to‘lanmaydi**) va ikkala Ref’ni faqat xotirada solishtiradi. Ref’ning o‘zi
     ham, uning hash’i ham hech qayerga yozilmaydi. Natija `summary.json` → `refRepeat`:
     - `sameRef: false` — Ref har init’da yangi. Kutilgan natija: «bitta Ref = bitta buyurtma» kaliti (`refKey`) halol
       buyurtmalarni to‘smaydi.
     - `sameRef: true` — Ref recipient’ga yoki xaridga bog‘langan, init’ga emas. Bu holatda bitta recipient’ga ketma-ket ikki
       buyurtma ikkinchisini HELD `DUPLICATE_PAYLOAD` qiladi; qoidani qayta ko‘rish uchun bosh sessiyaga xabar bering.
     - `sameRefKey` — katta-kichik harfni hisobga olmay solishtirish (adapterdagi `refKey` kabi). `sameRef: false`, lekin
       `sameRefKey: true` bo‘lsa, ikki Ref faqat harf registri bilan farq qiladi — adapter ularni bitta Ref deb hisoblaydi.
     - `sameReqId` — ikkinchi init yangi `req_id` berdimi (kutilgani: `false`).
     - `refRepeat` yo‘q — link’lardan birida aynan bitta Ref topilmadi (stdout’da `ref repeat check: not answered`).

     Har link payload’i yonida `linkPayloads.*[].ref` faqat `refLength`, `refCharset` (`case`: `lower` / `upper` / `mixed` /
     `digits`, `underscore`, `hyphen`) va `commentParse` (adapter qoidasi o‘qigani: `product`, `units`, `refShapeOk`) ni yozadi.

   - **Holder ismi — profil ismi, kontakt nomi emas.** U sizning kontaktlaringizda bo‘lsa, Telegram
     unga siz saqlagan nomni ko‘rsatadi — bu Fragment ko‘rsatadigan profil ismidan farq qiladi.
     Ismni holderning o‘zidan so‘rang (profilidagi aynan yozilishi) yoki kontakt nomini vaqtincha
     olib tashlab, profil ismini ko‘ring.
   - `nothing staged: premium holder name N partly found` chiqsa — N-chi `--premium-holder-name`
     profildagidan farq qiladi: qayta nusxalab, yana ishga tushiring.
   - `withheld: search-premium-holder.json values (N not plain text; strict)` chiqsa — bu xato
     emas: holder javobidagi N ta satr (yoki kalit) lug‘atdan tashqari so‘z saqlagani uchun
     `<REDACTED:secret>` bilan yozildi (10-bo‘lim, qat’iy matn). Shu qatorni chatga yozing; qayta
     ishga tushirish shart emas.
   - `withheld: <fayl> values (N owner name not covered by --name; strict)` chiqsa — Fragment
     ko‘rsatgan ismingizda `--name` larda yo‘q so‘z bor (yoki javobdan ism o‘qilmadi), shuning uchun
     fayllar qat’iy matnda yozildi. Profildagi ismni to‘liq (`--name "<to‘liq ism>"`) qayta
     nusxalab, yana ishga tushiring.
   - `--username` **`@` siz** yoziladi: PowerShell `@` ni splatting deb tushunadi.
   - `--name`: Telegram profilidagi ism **aynan nusxalanadi** — to‘liq ism, ism va familiya
     alohida-alohida. Ismda o‘ yoki g‘ bo‘lsa, har apostrof shakli bilan ham bering (`O'`, `O‘`,
     `Oʻ`, `Oʼ`; vosita ularni bir xil deb hisoblaydi, lekin ortiqchasi zarar qilmaydi).
   - `--wallet`: Fragment’ga ulangan **aynan o‘sha** hamyon (Tonkeeper’dan nusxa), unda 0 TON.
     Boshqa hamyon berilsa, haqiqiy hamyon staging’da qolishi mumkin.
   - `--phone`: ishchi akkaunt raqami; `--telegram-id` va `--username` ham ishchi akkauntniki.
   - `--name` majburiy (`--redact` qatori yetmaydi). `nothing staged: name N partly found`
     chiqsa, N-chi `--name` dagi so‘zlardan biri profildagidan farq qiladi (imlo, H/X, ortiqcha
     harf): profildan qayta nusxalab, yana ishga tushiring.
   - `node` ga opsiya bermang (`node --inspect …` rad etiladi, exit 2).
   - `--ton-connect` faqat bosh sessiya aytsa qo‘shiladi.
   - Muqobil (tavsiya etilmaydi): `npm run -s fragment:record -w worker --logs-max=0 -- …`;
     vosita npm orqali ishga tushganini sezsa, qiymatsiz ogohlantirish chiqaradi.
8. Natija: chatga faqat yuqoridagi ruxsat etilgan qatorlar va exit kodi. Staging papkada
   (`$env:USERPROFILE\Desktop\ggpin-fixtures-staging\<vaqt>`) qidiring: username (oddiy va
   `%40<username>`), Telegram id, hamyon manzilining birinchi 4–6 va oxirgi 8 belgisi,
   ismingizdagi har so‘z, telefon raqamingiz; `--premium-holder` berilgan bo‘lsa, holder
   username’i (oddiy va `%40<username>`) va ismidagi har so‘z ham (lotin va kirill yozuvida); `--gift-recipient` berilgan bo‘lsa, uning
   username’i (oddiy va `%40<username>`) va ismidagi har so‘z ham (lotin va kirill yozuvida). Hech
   narsa topilmasa —
   «tayyor» deysiz; bosh sessiya ko‘rib chiqadi.
9. Bosh sessiya ko‘rib chiqqandan keyin **barcha** `$env:USERPROFILE\Desktop\ggpin-secrets\fragment-raw\<vaqt>`
   run papkalarini o‘chiring (bir necha marta ishga tushirilgan bo‘lsa — har birini). Cookie fayli
   S7 importidan keyin o‘chiriladi.
10. Izlarni tozalash: `Clear-History`, so‘ng `(Get-PSReadLineOption).HistorySavePath` faylidan
    shu qiymatlar bor qatorlarni qidirib o‘chiring: cookie, Telegram id, hamyon manzili, telefon,
    **sizning, holderning va gift recipient’ning username’lari** (oddiy va `%40<username>`) va
    **ularning ismlari**
    (har so‘zi). 7-banddagi `SaveNothing` yoqilgan bo‘lsa ham tekshiring (u faqat o‘sha oynada,
    yoqilgan paytdan boshlab amal qiladi). npm ishlatilgan bo‘lsa,
    `$env:LocalAppData\npm-cache\_logs` ichidagi shu vaqtdagi log fayllarini o‘chiring.
11. Hodisa yuz bersa (sir staging’ga yoki boshqa joyga tushdi): fragment.com’da **Log out**;
    Telegram → Settings → Privacy and Security → Active Websites → Fragment → **Disconnect**;
    Tonkeeper’da Fragment ulanishini uzing; `fragment-raw` va staging papkalarini o‘chiring.
    Holder ma’lumoti (username, ism) sizgan bo‘lsa — **holderni xabardor qiling**: nima va qayerga
    tushganini ayting.
    (Hodisa bo‘lmasa, Active Websites dagi Fragment uzilmaydi — 3-band.) Qayta kirish ham
    brauzerda Telegram orqali, faqat mavjud telefonda tasdiqlanadi.

## Manbalar (rasmiy emas, ishonchsiz)

- [Habr: Fragment ichki API chaqiruvlari haqida maqola](https://habr.com/ru/articles/1095242/) —
  `initBuyStarsRequest` (`recipient`, `payment_method`, `quantity`), `getBuyStarsLink`
  (`id`, `transaction`, `show_sender`, `account`, `device`), `/api?hash=…`.
- [s1qwy/fragment-api-py (GitHub)](https://github.com/s1qwy/fragment-api-py) — metod nomlari,
  sarlavhalar, cookie nomlari, `hash` regex’i. **Diqqat:** kutubxona konstantalarida
  `FEE_ADDRESS` va 1,5% `FEE_BASIS_POINTS` bor — begona manzilga komissiya. Uni ishlatmaymiz,
  koddan ko‘chirmaymiz (faqat o‘qildi).
- [NightStrang6r/FragmentAPI (GitHub)](https://github.com/NightStrang6r/FragmentAPI) — uchinchi
  tomon xizmati: cookie va hamyon seed’ini **ularning serveriga** yuborishni so‘raydi. Hech
  qachon ishlatilmaydi; ichki endpointlar haqida ma’lumot bermaydi.
- `docs/06-FULFILLMENT.md`, skill `fragment-ton`, plan §7.
