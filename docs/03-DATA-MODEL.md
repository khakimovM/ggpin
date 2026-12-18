# 03 — Ma'lumotlar modeli

> **Haqiqat manbai — `packages/db/prisma/schema.prisma`** (Prisma 7, D-22). Migratsiyalar:
> `packages/db/prisma/migrations/20261029185158_init`, `20261031120000_domain_guardrails`
> ("Migratsiya 2" bo‘limi — trigger va `CHECK`lar faqat shu yerda), `20261101100000_discount_below_full_price`
> ("Migratsiya 3"), `20261102105448_auth_bot_guardrails` ("Migratsiya 4") va
> `20261102171806_login_session_link` + `20261102172000_login_session_link_check` ("Migratsiya 5"),
> `20261103164533_d30_column_renames` + `20261103165000_bonus_reward_check_null_safe` ("Migratsiya 6") va
> `20261103170006_catalog_pricing` ("Migratsiya 7"), `20261104120000_cost_snapshot_window_index` ("Migratsiya 8") va
> `20261104130000_p4_wallet_p2p` + `20261104130100_p4_wallet_p2p_checks` + `20261104130200_p4_review_kind_daily_limit` +
> `20261105090000_p4_wallet_p2p_hardening` + `20261105160000_p4_wallet_p2p_guards` +
> `20261105200000_p4_wallet_p2p_immutables` + `20261107090000_p4_bank_message_card_date_index` ("Migratsiya 9") va
> `20261111100000_p5_orders_fulfillment` + `20261111100100_p5_orders_fulfillment_checks` +
> `20261111100200_p4_bank_message_source_msg_index` ("Migratsiya 10"), `20261113120000_p5_order_purchase_ledger_check`
> ("Migratsiya 11"), `20261128100000_p11_ledger_links` ("Migratsiya 12"), `20261129100000_p9_admin_indexes` ("Migratsiya 13") va
> `20261127100000_p10_promo` + `20261127100100_p10_promo_checks` + `20261130100000_p10_rewards_guard` ("Migratsiya 16"). Bu hujjat sxemani tushuntiradi, nusxasini
> saqlamaydi: ikkalasi farq qilsa, to‘g‘ri bo‘lgani — `schema.prisma`. Sxema o‘zgarsa shu fayl
> ham o‘sha o‘zgarishda yangilanadi.

## Asosiy qoidalar

- Pul: `BigInt`, birligi ustun nomida (`Tiyin`, `MicroUsdt`, `NanoTon`, `Minor`). `Decimal`/`Float` yo‘q.
- Balans saqlanmaydi: `LedgerEntry` yig‘indisi. `Wallet` jadvali faqat **qulf** (row lock) uchun.
  Qabul kartasi (`TopupCard`) uchun alohida qator emas, tranzaksiya advisory qulfi (`lockTopupCard`, Migratsiya 9).
- Idempotentlik — unique indekslar orqali (quyidagi jadval).
- `Order.status` faqat `order-state.ts` orqali o‘zgaradi; `OrderStatus` enum `ORDER_STATUSES` bilan
  bir xil (DB testi tekshiradi).
- id — `cuid(2)`; jadval nomlari model nomlari bilan bir xil (`"Wallet"`, `"LedgerEntry"`).

## Modellar (45 ta model, 22 ta enum)

| Guruh         | Modellar                                                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foydalanuvchi | `User`, `Wallet`                                                                                                                                   |
| Hamyon        | `LedgerEntry` (so‘m), `CoinEntry` (keshbek tangalari)                                                                                              |
| Katalog       | `Category`, `Product`, `Sku`, `ProductRoute`, `Voucher`, `MediaAsset`                                                                              |
| Narx          | `FxRate`, `FxJumpLimit`, `CostSnapshot`, `Quote`                                                                                                   |
| Buyurtma      | `Order`, `OrderEvent`, `FulfillmentAttempt`                                                                                                        |
| To‘lov        | `PaymentIntent`, `Payment`                                                                                                                         |
| P2P karta     | `TopupCard`, `BankMessage`, `BankMessageText`, `BankMessageOutcome`, `PaymentReview`, `BankFeedCursor`, `BankFeedAccount`, `BankFeedAuthorization` |
| Promo         | `BonusCode`, `BonusRedemption`, `DiscountTier`, `DiscountCode`                                                                                     |
| Fragment      | `FragmentSession`, `WalletSnapshot`, `TonTransfer`                                                                                                 |
| Ta’minotchi   | `SupplierCredential`, `SupplierCredentialCheck` (D-120)                                                                                            |
| Auth / admin  | `WebSession`, `LoginRequest`, `AdminUser`, `AdminSession`, `AuditLog`, `Broadcast`, `Setting`                                                      |

## Idempotentlik unique'lari

| Jadval               | Unique                                                                                                                                                                            | Nimani himoya qiladi                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `Payment`            | `(provider, providerTxnId)`                                                                                                                                                       | provayder callback'i takrorlansa                                                                                                         |
| `Order`              | `(userId, idempotencyKey)`, `quoteId`                                                                                                                                             | buyurtma ikki marta yaratilmasin                                                                                                         |
| `PaymentIntent`      | `(userId, idempotencyKey)`                                                                                                                                                        | intent ikki marta yaratilmasin                                                                                                           |
| `PaymentIntent`      | `(cardId, amountTiyin)` `WHERE status='PENDING'`; `(userId)` `WHERE status='PENDING' AND provider='P2P_CARD'`; `EXCLUDE (cardId, amountTiyin, tsrange(createdAt, reservedUntil))` | kartada bir xil summa ikki kishiga berilmasin (band summa `reservedUntil` gacha); foydalanuvchida bitta kutilayotgan P2P so‘rov          |
| `PaymentIntent`      | `payTokenHash`                                                                                                                                                                    | pay-link tokeni bitta so‘rovga tegishli                                                                                                  |
| `BankMessage`        | `(senderId, tgMessageId)`                                                                                                                                                         | bir bank xabari qayta o‘qilsa ikki marta saqlanmaydi                                                                                     |
| `BankMessageOutcome` | `bankMessageId`, `paymentId`                                                                                                                                                      | bir xabar — bitta natija; bir to‘lov — bitta natija                                                                                      |
| `Payment`            | `bankMessageId`, `reviewId`                                                                                                                                                       | bir bank xabari bitta to‘lov beradi (P2P idempotentligi); bir review bitta to‘lov beradi                                                 |
| `PaymentReview`      | `(bankMessageId, kind)`                                                                                                                                                           | bir xabar uchun bir turdagi review bitta                                                                                                 |
| `TopupCard`          | `(bank, last4)` `WHERE status<>'RETIRED'`                                                                                                                                         | bank bot kartani faqat `last4` bilan bildiradi, shuning uchun ikki faol karta bir juftlikka ega bo‘lmaydi                                |
| `FulfillmentAttempt` | `(orderId, attemptNo)`                                                                                                                                                            | urinish raqami bir marta                                                                                                                 |
| `LedgerEntry`        | `(refType, refId, kind)`                                                                                                                                                          | bitta pul harakati bir marta yoziladi                                                                                                    |
| `CoinEntry`          | `(refType, refId, kind)`                                                                                                                                                          | bitta tanga harakati bir marta yoziladi                                                                                                  |
| `BonusRedemption`    | `(codeId, userId)`                                                                                                                                                                | bonus kod foydalanuvchiga bir marta                                                                                                      |
| `FulfillmentAttempt` | `(orderId)` `WHERE status IN ('SENDING','SENT','UNKNOWN','CONFIRMED')`                                                                                                            | buyurtmada bitta tirik yoki tasdiqlangan urinish (Migratsiya 10)                                                                         |
| `TonTransfer`        | `(network, walletAddress)` `WHERE status IN ('SIGNED','BROADCAST')`; `(network, walletAddress, seqno)` `WHERE status<>'EXPIRED'`; `attemptId`, `extMsgHash`, `txHash`             | tarmoqda hamyonda bitta hal qilinmagan xabar (Redis qulfidan mustaqil to‘siq); seqno bitta tirik xabarniki; bir urinish — bitta transfer |
| `FragmentSession`    | `((true))` `WHERE status='ACTIVE'`                                                                                                                                                | bitta faol Fragment sessiyasi                                                                                                            |
| `FulfillmentAttempt` | `(adapter, supplierOrderId)`                                                                                                                                                      | ta’minotchining bitta buyurtmasi faqat bitta urinishga tegishli; `NULL` ruxsat etiladi                                                   |
| `FulfillmentAttempt` | `(adapter, externalRef)`                                                                                                                                                          | bitta tashqi to‘lov (TON hash / yetkazib beruvchi buyurtma id) faqat bitta urinishga tegishli; `NULL` ruxsat etiladi                     |

## D-23 o‘zgarishlari (boshlang‘ich loyihaga nisbatan)

1. **Hamma `*Id` — haqiqiy FK.** Har biriga `@relation` va indeks qo‘shildi (32 ta FK). `onDelete`:
   hamma joyda `Restrict` (pul va audit tarixi kaskad bilan o‘chib ketmasin; `SetNull` ham yo‘q —
   u tarix qatorini jimgina o‘zgartirardi). Yagona istisno — `Cascade`: `WebSession`, `AdminSession`
   (tarix saqlamaydigan kirish ma'lumotlari). FK bo‘lmagan joylar (polimorf havola):
   `LedgerEntry`/`CoinEntry` `(refType, refId)`, `AuditLog` `actorId`/`targetId`, `Setting.updatedBy`.
2. **`updatedAt` faqat o‘zgaradigan jadvallarda.** Append-only jadvallarda yo‘q: `LedgerEntry`,
   `CoinEntry`, `AuditLog`, `OrderEvent`; o‘zgarmas snapshot'lar: `FxRate`, `FxJumpLimit`, `CostSnapshot`, `WalletSnapshot`,
   `BonusRedemption`, `Wallet`. Qo‘shildi (qatorlari o‘zgaradi): `Category`, `Sku`, `ProductRoute`,
   `Voucher`, `Quote`, `PaymentIntent`, `Payment`, `BonusCode`, `DiscountTier`, `DiscountCode`,
   `WebSession`, `LoginRequest`, `AdminUser`, `AdminSession`, `Broadcast`. 4-fazada (Migratsiya 9) `updatedAt`siz
   qo‘shilganlar: `BankMessage`, `BankMessageText`, `BankMessageOutcome`; `updatedAt` bilan: `TopupCard`,
   `PaymentReview`, `BankFeedCursor`.
3. **Idempotentlik:** `Order.requestHash` va `PaymentIntent.idempotencyKey` + `requestHash`
   (`@@unique([userId, idempotencyKey])`) qo‘shildi: bir xil kalit + boshqa body → `409 IDEMPOTENCY_CONFLICT`.
4. **`Voucher` ↔ `Order` bog‘lanishi bitta:** faqat `Voucher.orderId` (`@unique`). `Order.voucherId`
   olib tashlandi — ikki tomonli havola bir-biriga zid bo‘lishi mumkin edi. Zahirada turadigan
   va sotiladigan qator voucher, shuning uchun havolani inventar tomoni ushlaydi; buyurtma
   uni `Order.voucher` orqali o‘qiydi.
5. **Qo‘shimcha indekslar:** `Product.categoryId`, `Sku.productId`, `Quote` (`skuId`, `productId`,
   `fxRateId`, `discountCodeId`, `expiresAt`), `Order` (`productId`, `skuId`), `PaymentIntent`
   (`quoteId`, `status+createdAt`), `Payment` (`intentId`, `status+createdAt`), `BonusCode.createdById`,
   `BonusRedemption.userId`, `DiscountCode.tierId`, `AdminSession.adminId`, `Broadcast.createdById`,
   `WebSession.familyId`, `AuditLog (actorId, createdAt)`, `WalletSnapshot.createdAt`.
6. **Generator:** `prisma-client` (Prisma 7), `moduleFormat = "cjs"`, natija `packages/db/src/generated`
   (git'da yo‘q, `npm run build -w @repo/db` yaratadi). `datasource`da URL yo‘q — u `prisma.config.ts`
   (faqat CLI) va ilovalarning tekshirilgan konfigidan keladi.

Eslatma: `Setting.updatedBy`, `LedgerEntry.refId` kabi polimorf maydonlar FK emas; ularning
yaxlitligi servis qatlamida ta'minlanadi.

## Migratsiya 2: `20261031120000_domain_guardrails`

Faqat qo‘shimcha (additive) o‘zgarishlar: hech bir ustun yoki jadval o‘chirilmagan va nomi o‘zgartirilmagan.
Prisma ifodalay olmaydigan qismlar (trigger va `CHECK`) xom SQL sifatida shu migratsiyada; ular
`schema.prisma`da ko‘rinmaydi, lekin DB testlari (`packages/db/test/*.e2e.test.ts`) har birini tekshiradi.

1. **`Order.fxRateId`** — `FxRate`ga haqiqiy FK (`Restrict`), indeksli, `NOT NULL`. Qoida: buyurtma
   narxlangan FX snapshot id'sini o‘zida saqlaydi (avval faqat `Quote`da edi). Qiymat yaratilish
   paytida `Quote.fxRateId` bilan bir xil bo‘lishi servis qatlamida ta'minlanadi. Migratsiya paytida
   dev va test bazalarida `Order` jadvali bo‘sh edi, shuning uchun to‘ldirish (backfill) kerak bo‘lmadi.
2. **Append-only DB darajasida.** `LedgerEntry`, `CoinEntry`, `OrderEvent`, `AuditLog` jadvallarida
   `BEFORE UPDATE OR DELETE` qator triggeri (`ggpin_forbid_mutation()`) istisno ko‘taradi. `TRUNCATE`
   qator triggerlarini ishga tushirmaydi — test tozalash shunga tayanadi (`TRUNCATE ... CASCADE`);
   productionda ilova roliga `TRUNCATE` huquqi berilmaydi. Xato kodi — loyihaga xos SQLSTATE `GG001`
   (`20261031130000_append_only_error_code` migratsiyasi). Dastlabki `restrict_violation` (23001) kodini
   Prisma pg adapteri FK xatosiga o‘xshatib ko‘rsatar va trigger matnini yashirar edi; `GG001` bilan
   kod ham, `… is append-only` matni ham klientgacha yetib boradi.
3. **`CHECK` cheklovlari:**

   | Jadval                         | Cheklov                                                                                                                                                             |
   | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `LedgerEntry`                  | ishora turga qarab (jadval pastda); noma'lum tur rad etiladi (`ELSE false`) — yangi tur qo‘shilsa, cheklov ham yangilanadi                                          |
   | `CoinEntry`                    | `EARN` > 0; `SPEND`, `EXPIRE` < 0; `ADJUSTMENT` ≠ 0; `REVERSAL` < 0 (faqat keshbekni qaytaradi; migratsiya 12, `CoinEntry_reversal_sign_check`)                     |
   | `Order`, `Quote`               | `quantity` > 0, `priceTiyin` > 0, `costMinor` > 0, `maxCostMinor` ≥ `costMinor`                                                                                     |
   | `Order`                        | `0 ≤ discountTiyin < priceTiyin` (`priceTiyin` — chegirmadan oldingi narx; 3-migratsiyada qat'iylashtirilgan)                                                       |
   | `PaymentIntent`, `Payment`     | `amountTiyin` > 0                                                                                                                                                   |
   | `Sku`                          | `quantity` > 0, `minMarginTiyin` ≥ 0, `markupBps` ≥ 0 (ustama 100% dan oshishi mumkin, shuning uchun yuqori chegara yo‘q)                                           |
   | `Sku`                          | `fixedPriceTiyin` — `NULL` yoki `> 0`, butun so‘m (`% 100 = 0`), `≤ 10 000 000 000` (100 mln so‘m) (`Sku_fixed_price_check`, migratsiya `p9_sku_fixed_price`, D-87) |
   | `Product`                      | `minQty`, `maxQty` > 0 va `minQty` ≤ `maxQty`; `allowCustomQty` bo‘lsa ikkalasi ham to‘ldirilgan (`_custom_qty_check`, 7-migratsiya)                                |
   | `CostSnapshot`                 | `costMinor` > 0, `basisQuantity` > 0, `currency` ∈ `TON`, `USDT`; `adapter`, `source` bo‘sh emas (7-migratsiya)                                                     |
   | `Quote`                        | `costCurrency` ∈ `TON`, `USDT` (`_cost_currency_check`, 7-migratsiya)                                                                                               |
   | `Voucher`                      | `costMicroUsdt` > 0                                                                                                                                                 |
   | `FulfillmentAttempt`           | `attemptNo` > 0, `costMinor` ≥ 0                                                                                                                                    |
   | `WalletSnapshot`               | `nanoTon` ≥ 0, `microUsdt` ≥ 0 (6-migratsiyada ustunlar nomi o‘zgargan, CHECK nomi bilan birga ko‘chgan)                                                            |
   | `BonusCode`                    | `maxUses` > 0, `0 ≤ usedCount ≤ maxUses` (`_usage_check`); aynan bitta mukofot ustuni, `rewardType` ga mos, > 0 (`_reward_check`, 6-migratsiya)                     |
   | `DiscountTier`, `DiscountCode` | `bps` 0..9999 (3-migratsiyada qat'iylashtirilgan); `DiscountTier.priceCoins` > 0                                                                                    |
   | `FxRate`                       | `rate` — musbat o‘nlik qator, ko‘pi bilan 18 xona (`money.ts` bilan bir xil); `pair` ∈ `USDT_UZS`, `TON_USDT`, `TON_UZS` va `source` bo‘sh emas (7-migratsiya)      |
   | `FxJumpLimit`                  | `maxJumpBps` 500..3000 (`FxJumpLimit_maxJumpBps_check`; 20261217120000_fx_jump_limit)                                                                               |
   | `User`                         | `referredById` ≠ `id` (o‘zini o‘zi taklif qila olmaydi)                                                                                                             |

   `Quote`da chegirma ustuni yo‘q, shuning uchun "chegirma ≤ narx" cheklovi faqat `Order`da.

4. **Yangi `LedgerKind.REFERRAL_BONUS_REVERSAL` (−).** Yetkazilgan buyurtma admin tomonidan qaytarilsa,
   referal bonusi shu tur bilan bekor qilinadi. Keshbek uchun yangi tur kerak emas: `CoinKind.REVERSAL` bor.
   `LedgerEntry` ishora jadvali:

   | `kind`                    | `amountTiyin` |
   | ------------------------- | ------------- |
   | `TOPUP`                   | > 0           |
   | `REFUND`                  | > 0           |
   | `REFERRAL_BONUS`          | > 0           |
   | `TOPUP_REVERSAL`          | < 0           |
   | `PURCHASE`                | < 0           |
   | `REFERRAL_BONUS_REVERSAL` | < 0           |
   | `ADJUSTMENT`              | ≠ 0           |

5. **`refType` kelishuvi.** `(refType, refId, kind)` unique — idempotentlik himoyasi, shuning uchun bitta
   buyurtmaga bitta `REFUND`. Avtomatik qaytarish (xato/bekor) va admin'ning to‘liq qaytarishi
   `ORDER/<orderId>` bilan yoziladi. Admin'ning **qisman** qaytarishi va tuzatishlari
   `refType = 'ADMIN_ACTION'`, `refId = AuditLog.id` bilan yoziladi — shunda bir buyurtmaga bir necha
   qisman qaytarish to‘qnashmaydi, bir xil audit amali esa ikki marta yozilmaydi. `refType` qiymatlari:
   `PAYMENT | ORDER | REFERRAL | ADMIN_ACTION`.
6. **`FulfillmentAttempt (adapter, externalRef)` unique.** `NULL` qiymatlar Postgres'da to‘qnashmaydi.
   Oddiy `@@index([externalRef])` saqlab qolindi: reconciler zanjirdan olingan hash bo‘yicha faqat
   `externalRef` bilan qidiradi, unique esa `adapter` bilan boshlangani uchun bunga yaramaydi.
7. **`createdAt` qo‘shildi:** `Category`, `Sku`, `ProductRoute`, `DiscountTier`, `Setting`,
   `FragmentSession`. Endi hamma modelda `createdAt` bor (sxema testi tekshiradi).
8. **`Payment.provider` uchun alohida indeks kerak emas:** `@@unique([provider, providerTxnId])` indeksi
   `provider` bilan boshlanadi va shu so‘rovlarga xizmat qiladi.

## Migratsiya 3: `20261101100000_discount_below_full_price`

Faqat `CHECK` cheklovlari o‘chirilib, qatʼiyroq shaklda qayta yaratildi; ustun, jadval va maʼlumotga
tegilmadi.

- Muammo: 2-migratsiyada `bps BETWEEN 0 AND 10000` va `discountTiyin <= priceTiyin` 100% chegirmaga
  ruxsat berar edi. Lekin xarid `LedgerEntry(PURCHASE)` yozadi (summa **< 0**), qaytarish esa
  `REFUND` (**> 0**): to‘liq chegirmali buyurtmaning yozuvi `LedgerEntry` cheklovidan o‘tmay, checkout
  tranzaksiyasi DB xatosi bilan yiqilar edi. PRDʼdagi chegirma darajalari 0,2–1,5%, yaʼni 100% kerak emas.
- Yangi qoida: `DiscountTier.bps`, `DiscountCode.bps` ∈ [0, 9999]; `Order.discountTiyin` ∈ [0, `priceTiyin`).
  Cheklov nomlari o‘zgarmadi (`DiscountTier_values_check`, `DiscountCode_bps_check`, `Order_discount_check`).
- Xavfsizlik: qo‘llashdan oldin dev va test bazalarida chegaradagi qator (`bps >= 10000`,
  `discountTiyin >= priceTiyin`) yo‘qligi tekshirildi, shuning uchun qayta qo‘shish xatosiz o‘tadi.
- Servis qatlamida (keyingi fazalar) chegirma hisoblash ham shu qoidaga amal qiladi: narx kamida 1 tiyin.

## Migratsiya 4: `20261102105448_auth_bot_guardrails`

2-faza (autentifikatsiya + bot). Faqat qo‘shimcha: ustun, jadval o‘chirilmadi, nomi yoki turi
o‘zgarmadi. Yozilgan paytda `LoginRequest` dev va test bazalarida bo‘sh edi.

- **`User.botBlockedAt DateTime?`** — foydalanuvchi botni bloklagan vaqt (`my_chat_member` → `kicked`
  yoki `sendMessage` 403). Bu admin bloki **`isBlocked` emas**: `isBlocked` `403 USER_BLOCKED` beradi va
  Mini App/vebga kirishni yopadi, `botBlockedAt` esa faqat bot xabarlarini to‘xtatadi. Foydalanuvchi
  botni qayta ishga tushirsa (`/start` yoki `member`) — `null` bo‘ladi. docs/07 dagi "`isBlocked=true`"
  iborasi shu ustun bilan almashtirildi (D-28).
- **`LoginRequest` indeksi** `(status, expiresAt)` — muddati o‘tgan so‘rovlarni tozalovchi sweep uchun.
- **`LoginRequest` `CHECK`lari** (`kind`/`status` matn bo‘lib qoladi — enumʼga o‘tkazish tur
  o‘zgarishi bo‘lardi; cheklovlar xuddi shu himoyani beradi va yangi qiymat aniq qo‘shilmaguncha rad etadi):
  - `LoginRequest_attempts_check`: `attempts BETWEEN 0 AND 5` — `packages/shared/src/auth/auth-constants.ts`
    dagi `OTP_MAX_ATTEMPTS = 5` bilan birga o‘zgaradi.
  - `LoginRequest_kind_check`: `kind IN ('USER','ADMIN')`.
  - `LoginRequest_status_check`: `status IN ('PENDING','CODE_SENT','USED','EXPIRED','DENIED')`.
  - `LoginRequest_code_sent_check`: `CODE_SENT` holatida `codeHash` va `telegramId` majburiy.
- **DDLsiz maʼno o‘zgarishi:** `LoginRequest.codeHash` = hex HMAC-SHA256(`OTP_PEPPER`, `nonce:code`);
  `WebSession.refreshHash` = HMAC-SHA256(`JWT_REFRESH_SECRET`, token). Peppersiz oddiy sha256 6 xonali
  kodni DB nusxasidan bir zumda topishga imkon berardi. Jadvallar bo‘sh edi, backfill kerak emas.
- Isbot: `packages/db/test/check-constraints-auth.e2e.test.ts`.

## Migratsiya 5: `20261102171806_login_session_link` + `20261102172000_login_session_link_check`

2-faza review tuzatishlari (D-29). Faqat qo‘shimcha. Ikkiga bo‘lingan, chunki birinchisi dev
bazaga allaqachon qo‘llangan edi va qo‘llangan migratsiya tahrirlanmaydi.

- **`LoginRequest.sessionFamilyId String?`** — shu kod bilan ochilgan web sessiya oilasi.
  `verify` uni `USED` bilan bitta tranzaksiyada yozadi. Botdagi «Bu men emasman» kod
  ishlatilgandan keyin bosilsa, aynan shu oila bekor qilinadi va so‘rov `DENIED` bo‘ladi.
- **Indeks `(telegramId, expiresAt)`** — botning "10 daqiqada 5 kod" sanog‘i uchun. Bu sanoq
  oldin butun jadvalni ko‘rib chiqardi (Seq Scan).
- **`LoginRequest_session_family_check`:** `sessionFamilyId` faqat `USED` yoki `DENIED` holatida
  bo‘lishi mumkin.
- `createdAt` endi servisdagi soatdan yoziladi (DB `now()` emas). Kod yetkazilmay qolganda
  so‘rov `PENDING` holatiga qaytariladi va `expiresAt = createdAt + 10 daqiqa` bo‘ladi.
- Isbot: `packages/db/test/check-constraints-auth.e2e.test.ts`.

## Migratsiya 6: `20261103164533_d30_column_renames` + `20261103165000_bonus_reward_check_null_safe`

D-30.2 (egasi tasdiqlagan): ustun nomlari `rules/40` nomlash qoidasiga (`nanoTon`, `microUsdt`) keltirildi
va promo mukofoti tur bo‘yicha ajratildi. Ikkiga bo‘lingan, chunki birinchisi lokal bazalarga
allaqachon qo‘llangan edi va qo‘llangan migratsiya tahrirlanmaydi.

- **`WalletSnapshot.tonNano` → `nanoTon`, `usdtMicro` → `microUsdt`:** haqiqiy `RENAME COLUMN`
  (Prisma DROP+ADD chiqargan edi, qo‘lda almashtirilgan). Ma'lumot saqlanadi;
  `WalletSnapshot_balances_check` ustun nomi bilan birga o‘zi ko‘chadi.
- **`BonusCode.rewardValue` o‘rniga `rewardTiyin BIGINT?` va `rewardCoins BIGINT?`.** `DO $` qo‘riqchisi:
  jadvalda qator bo‘lsa migratsiya `RAISE EXCEPTION` bilan to‘xtaydi (ma'lumot jim yo‘qolmaydi).
  `BonusCode_usage_check` qayta yaratildi: avvalgi semantika (`maxUses` > 0, `0 ≤ usedCount ≤ maxUses`),
  faqat `rewardValue` > 0 sharti `BonusCode_reward_check` ga ko‘chdi.
- **`BonusCode_reward_check`:** `WALLET_TIYIN` → `rewardTiyin` > 0 va `rewardCoins` NULL; `COINS` → `rewardCoins` > 0
  va `rewardTiyin` NULL. Birinchi variant `IS NOT NULL`siz yozilgan edi va "ikkalasi ham NULL" holatini
  o‘tkazib yuborardi (CHECK natija NULL bo‘lsa o‘tadi); ikkinchi migratsiya buni tuzatadi.
- **Nega bitta (kichik) migratsiya yetarli:** productionda baza ham, deploy qilingan versiya ham yo‘q;
  DB testlaridan tashqari hech narsa bu ustunlarni o‘qimaydi; `WalletSnapshot` o‘zgarishi ma'lumotni
  saqlovchi RENAME; `BonusCode` ustunini olib tashlash bo‘shlik tekshiruvi bilan qo‘riqlangan; egasi
  D-30.2 da tasdiqlagan. Qiymat bor bo‘lganda expand → backfill → contract kerak bo‘lardi.
- Isbot: `packages/db/test/check-constraints-catalog.e2e.test.ts` (mukofot matritsasi, nomlar o‘zgargani).

## Migratsiya 7: `20261103170006_catalog_pricing`

3-faza (katalog va narx). Faqat qo‘shimcha; mavjud ustun o‘zgarmaydi.

- **Yangi model `CostSnapshot`** (o‘zgarmas, `updatedAt` yo‘q): `productId` (FK Restrict), `skuId?` (FK Restrict),
  `adapter`, `currency` (`TON` | `USDT`), `basisQuantity`, `costMinor` (nanoTON yoki microUSDT, shu miqdor uchun),
  `source` (`simulator` va h.k.). `skuId` NULL — mahsulot darajasidagi qator (Stars: `basisQuantity` 1).
  Indekslar: `(productId, skuId, createdAt)` (oxirgi snapshot'ni topish; `productId` FK'si ham shu bilan qoplanadi),
  `skuId`.
- **`Sku(productId, quantity)` unique emas** (sxema bir miqdorli ikki paketni taqiqlamaydi).
  Erkin miqdorli mahsulotda bir xil miqdorli ikki **faol** paket bo‘lsa, erkin miqdor yopiladi (katalog
  `allowCustomQty: false` ko‘rsatadi, kotirovka `QTY_OUT_OF_RANGE` `{ min: null, max: null }` qaytaradi), chunki qaysi paket
  markup beradi noaniq; paketlar `skuId` bilan avvalgidek sotiladi. 9-bosqich admin paneli buning oldini oladi.
- **`Quote.costSnapshotId`** — NOT NULL, FK Restrict, indeksli: kotirovka qaysi tannarxdan chiqqani keyinroq ham
  isbotlanadi (`fxRateId` bilan birga). Eski kotirovka uchun snapshot'ni tiklab bo‘lmaydi, shuning uchun migratsiya
  `Quote` bo‘sh bo‘lmasa `RAISE EXCEPTION` bilan to‘xtaydi (avval `DO $` qo‘riqchisi, keyin ustun qo‘shiladi).
- **CHECK'lar** (hammasi NULL-xavfsiz, ya'ni natija hech qachon NULL bo‘lmaydi — CHECK NULL'ni o‘tkazib yuboradi):
  `CostSnapshot_values_check` va `FxRate_pair_check` faqat NOT NULL ustunlarga tayanadi; `Quote_cost_currency_check`
  NOT NULL `costCurrency` ustida; `Product_custom_qty_check` — `NOT "allowCustomQty" OR ("minQty" IS NOT NULL AND
"maxQty" IS NOT NULL)`: nullable `minQty`/`maxQty` faqat `IS NOT NULL` orqali tekshiriladi, `allowCustomQty` NOT NULL.
- **Triggerlar:** `FxRate_no_update` va `CostSnapshot_no_update` — `BEFORE UPDATE` qator triggeri, mavjud
  `ggpin_forbid_mutation()` (SQLSTATE `GG001`). Faqat UPDATE: bog‘langan qatorni DELETE qilishni `Quote`/`Order`
  dagi Restrict FK'lar to‘xtatadi, `TRUNCATE` (test tozalash) qator triggerini ishga tushirmaydi. Bog‘lanmagan
  snapshot'ni DELETE qilish taqiqlanmagan (plan shunday).
- Jadvallar bo‘sh edi (dev bazada `Quote`, `FxRate`, `Product` 0 qator), shuning uchun yangi CHECK'lar mavjud qatorga
  to‘qnashmaydi.
- Isbot: `packages/db/test/check-constraints-pricing.e2e.test.ts` (har CHECK uchun qabul/rad matritsasi, NULL
  holatlari, triggerlar, FK), `src/schema.test.ts`.

## Migratsiya 8: `20261104120000_cost_snapshot_window_index`

Faqat indeks qo‘shadi; ma’lumot va mavjud ustunlar o‘zgarmaydi (destruktiv emas, `CREATE INDEX`).

- **Yangi indeks `CostSnapshot_productId_createdAt_idx`** — `(productId, createdAt)`. Sabab: `CostSnapshot` faqat o‘sadi
  (sinxronlash har mahsulot/SKU uchun bir necha daqiqada bitta qator qo‘shadi), ikkita o‘qish esa `skuId` cheklanmagan yoki
  `IS NULL` bo‘lganda `createdAt` oralig‘i bilan filtrlaydi: katalog narxi (`productId IN (…) AND createdAt BETWEEN …`) va
  mahsulot darajasidagi eng yangi snapshot (`skuId IS NULL ORDER BY createdAt DESC LIMIT 1`). `(productId, skuId, createdAt)`
  indeksi `skuId` dan keyingi `createdAt` oralig‘ini chegaralay olmaydi, shuning uchun ikkalasi ham mahsulotning butun
  tarixini o‘qirdi (tarix bilan chiziqli o‘sadi).
- **Isbot** (`ggpin_test`, PostgreSQL 16, tranzaksiya ichida va `ROLLBACK`; 1 mahsulotda 50 000 snapshot, boshqa 50 mahsulotda
  5 000 tadan, `FxRate` 30 000 qator): katalog o‘qishi 462 → 15 buffer (2,6 ms → 0,1 ms); mahsulot darajasidagi eng yangi
  snapshot parallel `Seq Scan` (3 804 buffer, 16 ms) → `Index Scan Backward` (4 buffer, 0,1 ms). `latestFxRate` oldindan
  `FxRate_pair_createdAt_idx` dan foydalanadi (`Index Scan Backward`, 4–7 buffer) — o‘zgarmadi.
- Qoldiq cheklov (yangilandi): mahsulot darajasidagi qator (`skuId IS NULL`) endi faqat `allowCustomQty` mahsulotlar (Stars)
  uchun so‘raladi va ularda doim mavjud. `allowCustomQty = false` mahsulot (Premium) faqat SKU darajasidagi qatordan
  narxlanadi va mahsulot darajasidagi qator umuman so‘ralmaydi, shuning uchun "bo‘sh natija uchun butun tarixni o‘qish" yo‘li
  yopildi. Qolgan cheklov: Stars'da SKU qatori eskirib mahsulot darajasiga qaytilganda ham indeks mahsulot qatorlarini orqaga
  qarab o‘qiydi (topiladi, tarix bilan o‘sadi); kerak bo‘lsa keyin qisman indeks qo‘shiladi.

## Migratsiya 9: 4-faza — hamyon va P2P karta orqali to‘ldirish (D-31, D-37)

Yetti fayl. Qo‘llangan migratsiya tahrirlanmaydi, shuning uchun har review tuzatishi yangi faylda. Quyidagi tavsif —
**yettitasi qo‘llangandan keyingi holat**, jadval bo‘yicha. Qavsdagi belgilar (H1, M1…, m1…, N1…, Y1…) review
topilmalari; ular kod izohlari va testlarda ham shu nom bilan uchraydi.

| #   | Migratsiya                                       | Nima qiladi                                                                                                                                                                                                  |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `20261104130000_p4_wallet_p2p`                   | `GG002` qo‘riqchisi (`Payment` bo‘sh bo‘lmasa to‘xtaydi: `userId` ni taxmin qilmaydi); 10 enum, `PaymentProviderCode.P2P_CARD`; 6 jadval; `PaymentIntent` va `Payment` ustunlari; FK'lar va oddiy indekslar  |
| 2   | `20261104130100_p4_wallet_p2p_checks`            | CHECK'lar, partial unique'lar, `btree_gist` + EXCLUDE, append-only va karta identifikatori triggerlari. Alohida fayl: `ALTER TYPE … ADD VALUE` bilan qo‘shilgan `P2P_CARD` o‘sha tranzaksiyada ishlatilmaydi |
| 3   | `20261104130200_p4_review_kind_daily_limit`      | `PaymentReviewKind.NEW_ACCOUNT_LIMIT` → `DAILY_LIMIT` (`ALTER TYPE … RENAME VALUE`; 1-fayl qo‘llangan edi)                                                                                                   |
| 4   | `20261105090000_p4_wallet_p2p_hardening`         | S2 code-review: `PaymentReview.bankMessageId NOT NULL` (`GG002` qo‘riqchisi bilan), yangi FK'lar va CHECK'lar, `BankMessage_card_guard`, `PaymentIntent_p2p_guard`, `Payment_consistency_guard`              |
| 5   | `20261105160000_p4_wallet_p2p_guards`            | Ikkinchi review: to‘rt trigger funksiyasi `CREATE OR REPLACE` (triggerlar o‘sha funksiyalarga qarab turaveradi), yangi `BankMessageOutcome_links_guard`, ikki FK indeksi                                     |
| 6   | `20261105200000_p4_wallet_p2p_immutables`        | Uchinchi review: yangi `Payment_immutable_guard`, `PaymentReview_immutable_guard`; ikki funksiya `CREATE OR REPLACE`. Jadval, ustun, indeks o‘zgarishi yo‘q                                                  |
| 7   | `20261107090000_p4_bank_message_card_date_index` | S6 (D-43 (2)): `BankMessage(cardId, tgDate)` indeksi                                                                                                                                                         |

Faqat qo‘shimcha. Ikki yumshatish: `Payment.intentId` nullable bo‘ldi (review'dan yozilgan to‘lovda so‘rov yo‘q),
`Payment.userId` yangi va NOT NULL (dev va test bazada `Payment` 0 qator edi). Yangi kengaytma: `btree_gist` (trusted).
NULL-xavfsizlik: har nullable ustun CHECK ichida aniq `IS NOT NULL` bilan tekshiriladi, shuning uchun hech bir CHECK
NULL natija berib o‘tib ketmaydi. Partial indeks predikatlari enum literalini ishlatadi (`"provider" = 'P2P_CARD'`),
`::text` emas: cast `STABLE`, indeks predikati esa `IMMUTABLE` bo‘lishi shart.

### SQLSTATE kodlari

| Kod     | Maʼnosi                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------ |
| `GG001` | o‘zgarmas / append-only qator yoki taqiqlangan holat o‘zgarishi (2-migratsiyadan beri)           |
| `GG002` | migratsiya qo‘riqchisi: jadvalda migratsiya xavfsiz qayta talqin qila olmaydigan maʼlumot bor    |
| `GG003` | `BankMessage.cardId` xabarga mos emas                                                            |
| `GG004` | `Payment` o‘z intenti yoki bank xabari bilan ziddiyatli                                          |
| `GG005` | `BankMessageOutcome` boshqa bank xabariga tegishli to‘lov yoki review'ni nomlaydi (5-migratsiya) |
| `GG006` | avtomatik P2P kirim kartani umrlik qabul limitidan oshiradi (Migratsiya 12)                      |

**Qoida (5-faza S2 review N2):** `GG*` xabari (`RAISE EXCEPTION` matni, `DETAIL`, `HINT`) faqat **id**, **holat / enum kodi**
(`status`, `bank`, `source`, `provider`), jadval va ustun **nomlari** hamda o‘zgarmas sozlama qiymatini (masalan
`ggpin_ton_not_sent_margin_ms()`) o‘z ichiga oladi — **hech qachon qator qiymatini emas**: summa, narx, qabul qiluvchi, username,
`providerRef`, karta raqami, bank xabari matni, kalit yoki hash. Sabab: ilova bu matnni o‘zgarishsiz log qiladi
(`packages/shared/src/log-redaction/db-errors.ts` → `redactDatabaseError`, `describeErrorForLog`). Yangi trigger yozganda shu qoida
tekshiriladi.

### Enum'lar (10 yangi + 1 qiymat)

| Enum                      | Qiymatlar                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CardBank`                | `HUMO`, `UZCARD`                                                                                                                                                                                                                                       |
| `TopupCardStatus`         | `VERIFYING`, `ACTIVE`, `DRAINING`, `FULL`, `RETIRED`                                                                                                                                                                                                   |
| `BankFeedSource`          | `HUMO_BOT`, `UZCARD_BOT`                                                                                                                                                                                                                               |
| `BankParseStatus`         | `PARSED`, `UNRECOGNIZED`, `REJECTED`                                                                                                                                                                                                                   |
| `BankDirection`           | `CREDIT`, `DEBIT`                                                                                                                                                                                                                                      |
| `ChainStatus`             | `FIRST`, `OK`, `BREAK`, `NOT_APPLICABLE`                                                                                                                                                                                                               |
| `BankOutcome`             | `CREDITED`, `CARD_VERIFIED`, `DEBIT_RECORDED`, `REVIEW`                                                                                                                                                                                                |
| `PaymentReviewKind`       | `UNRECOGNIZED`, `REJECTED`, `CARD_UNKNOWN`, `CARD_RETIRED`, `CHAIN_BREAK`, `AUTO_CREDIT_PAUSED`, `NO_MATCH`, `AMBIGUOUS`, `DUPLICATE`, `TIME_SKEW`, `CANCELLED_LATE`, `DAILY_LIMIT`, `POSSIBLE_REVERSAL`, `USER_BLOCKED`, `CARD_LIMIT` (Migratsiya 12) |
| `PaymentReviewStatus`     | `OPEN`, `RESOLVED`                                                                                                                                                                                                                                     |
| `PaymentReviewResolution` | `CREDITED_USER`, `IGNORED`, `RETURNED_OFFLINE`, `CHAIN_ACCEPTED`                                                                                                                                                                                       |
| `PaymentProviderCode`     | mavjud enum'ga `P2P_CARD` qo‘shildi                                                                                                                                                                                                                    |

- `DAILY_LIMIT` bitta tur bilan ikkala kunlik chekni qamraydi (yangi akkaunt va barcha akkauntlar); qaysi biri oshgani
  `PaymentReview.note` da kod bilan yoziladi (`DAILY_LIMIT` yoki `NEW_ACCOUNT_DAILY_LIMIT`).
- Ro‘yxatlar `packages/shared/src/payments/bank-feed.ts` (`CARD_BANKS`, `TOPUP_CARD_STATUSES`, `BANK_FEED_SOURCES`,
  `BANK_PARSE_STATUSES`, `BANK_DIRECTIONS`, `CHAIN_STATUSES`, `BANK_OUTCOMES`, `REVIEW_KINDS`, `PAYMENT_REVIEW_STATUSES`,
  `PAYMENT_REVIEW_RESOLUTIONS`) va `intent-state.ts` (`INTENT_STATUSES`) bilan bir xil; `packages/db/src/payments-enums.test.ts`
  to‘plam tengligini tekshiradi (tartib ahamiyatsiz).

### `TopupCard` — qabul qiluvchi kartalarimiz

O‘zgaruvchan (`updatedAt` bor). `pan` — **o‘zimizning** qabul kartamiz raqami (E-13), faqat kutilayotgan so‘rov egasiga
ko‘rsatiladi; mijoz kartasining maʼlumoti hech qayerda saqlanmaydi.

| Ustun               | Tur               | Qoida                                                                       |
| ------------------- | ----------------- | --------------------------------------------------------------------------- |
| `bank`              | `CardBank`        | o‘zgarmas                                                                   |
| `pan`               | `String`          | 16 raqam; o‘zgarmas                                                         |
| `last4`             | `String`          | `= right(pan, 4)`; bank bot kartani faqat shu bilan bildiradi; o‘zgarmas    |
| `holderName`        | `String`          | bo‘sh emas (`btrim`); o‘zgarmas                                             |
| `status`            | `TopupCardStatus` | standart `VERIFYING`                                                        |
| `receiveLimitTiyin` | `BigInt`          | > 0; `card:add` da majburiy, umumiy standart yo‘q (E-9)                     |
| `monthlyLimitTiyin` | `BigInt?`         | NULL yoki > 0                                                               |
| `verifyAmountTiyin` | `BigInt`          | > 0; shu test o‘tkazmasi kelsa `VERIFYING → ACTIVE` (`verifiedAt` yoziladi) |
| `verifiedAt`        | `DateTime?`       | `VERIFYING` va `RETIRED` dan boshqa holatda majburiy                        |
| `retiredAt`         | `DateTime?`       | `RETIRED` ⇔ bor; o‘rnatilgach o‘zgarmaydi                                   |
| `autoCreditPaused`  | `Boolean`         | standart `false`                                                            |

- **CHECK:** `TopupCard_values_check` (pan `^[0-9]{16}$`, `last4 = right(pan,4)`, `receiveLimitTiyin` > 0,
  `monthlyLimitTiyin` NULL yoki > 0, `verifyAmountTiyin` > 0, ism bo‘sh emas); `TopupCard_retired_check`
  (`RETIRED` ⇔ `retiredAt`); `TopupCard_verified_check` (n1: `status IN ('VERIFYING','RETIRED') OR verifiedAt IS NOT NULL` —
  tasdiqlanmasdan `RETIRED` qilingan karta ham mumkin).
- **Unique:** `TopupCard_bank_last4_active_key` — `(bank, last4) WHERE status <> 'RETIRED'`: ikki tirik karta bir juftlikka
  ega bo‘lmaydi; `RETIRED` juftlikni bo‘shatadi (karta qayta chiqariladi). Ikki parallel `card:add` dan bittasi o‘tadi.
- **Indeks:** `(status, bank)`.
- **Trigger `TopupCard_identity_immutable`** (`ggpin_topup_card_identity_guard()`, `BEFORE UPDATE`, `GG001`): `bank, pan,
last4, holderName` o‘zgarmaydi (L6) — xabar kartaga moslangan, ochiq so‘rov va pay sahifasi shularga tayanadi; karta
  almashsa eskisi `RETIRED`, yangisi qo‘shiladi. `RETIRED` yakuniy va `retiredAt` o‘rnatilgach o‘zgarmaydi (N6: aks holda
  «eng oxirgi `RETIRED`» qoidasi ostidagi xabarlar jimgina boshqa kartaga o‘tib qolardi). Holat, limitlar va pauza
  (`RETIRED` kartada ham) o‘zgara oladi.
- **Qolgan holat grafi faqat TS'da** (`packages/shared/src/payments/card-state.ts`, `assertCardTransition`):
  `VERIFYING → ACTIVE | RETIRED`, `ACTIVE → FULL | DRAINING | RETIRED`, `FULL → ACTIVE | DRAINING | RETIRED`,
  `DRAINING → RETIRED`. `DRAINING` — yangi so‘rov berilmaydi, berilganlari `reservedUntil` gacha to‘lanadi. Oddiy
  `card:retire`: `ACTIVE`/`FULL` → `DRAINING`, `VERIFYING` → darhol `RETIRED`; favqulodda retire — darhol `RETIRED`,
  karta `PENDING` so‘rovlari `CANCELLED`. `FULL ↔ ACTIVE` olingan pulga qarab (D-45).
- **Qulf:** kartani o‘zgartiradigan yoki unda summa ajratadigan kod `lockTopupCard(tx, cardId)` ni oladi
  (`pg_advisory_xact_lock(hashtext(topupCardLockKey(id)))`, tranzaksiya oxirigacha; bir tranzaksiyada ikki karta qulfi
  olinmaydi).

### `PaymentIntent` — P2P to‘ldirish so‘rovi

1-migratsiyadagi ustunlar (`provider`, `amountTiyin`, `status`, `purpose`, `quoteId`, `idempotencyKey`, `requestHash`,
`expiresAt`) o‘zgarmagan. P2P so‘rovda: `provider = P2P_CARD`, `purpose = 'TOPUP'`, `amountTiyin` = asosiy summa + noyob
qo‘shimcha (foydalanuvchi aynan shu summani o‘tkazadi), `expiresAt` — `TOPUP_INTENT_TTL_SEC` bo‘yicha (standart 30 daqiqa).

| Yangi ustun       | Tur                                   | Qoida                                                                            |
| ----------------- | ------------------------------------- | -------------------------------------------------------------------------------- |
| `cardId`          | `String?` → `TopupCard` (FK Restrict) | P2P'da majburiy                                                                  |
| `baseAmountTiyin` | `BigInt?`                             | so‘ralgan summa, qo‘shimchasiz; P2P'da majburiy; NULL yoki > 0                   |
| `paidAt`          | `DateTime?`                           | `PAID` ⇔ bor (hamma provayder)                                                   |
| `reservedUntil`   | `DateTime?`                           | summa kartada shu paytgacha band; P2P'da majburiy; grace yagona saqlanadigan joy |
| `payTokenHash`    | `String?` `@unique`                   | pay-link tokenining HMAC-SHA256 xeshi (D-39); `POST /pay-link` uni almashtiradi  |

**CHECK'lar:**

- `PaymentIntent_amount_check` (2-migratsiya): `amountTiyin` > 0.
- `PaymentIntent_p2p_check`: P2P'da `cardId`, `baseAmountTiyin`, `reservedUntil` NOT NULL; `amountTiyin % 100 = 0` (butun
  so‘m); `baseAmountTiyin % 100000 = 0` (1 000 so‘m karrali); `amountTiyin − baseAmountTiyin` ∈ [100; 99 900] tiyin
  (1..999 so‘m qo‘shimcha); `expiresAt > createdAt`; `reservedUntil >= expiresAt` — EXCLUDE oralig‘i doim to‘g‘ri (teskari
  oraliq PostgreSQL'da xato, bo‘sh oraliq emas).
- `PaymentIntent_base_positive_check` (m1): `baseAmountTiyin` NULL yoki > 0 (`% 100000 = 0` ni 0 ham qanoatlantirardi).
- `PaymentIntent_paid_check`: `PAID` ⇔ `paidAt`.
- `PaymentIntent_p2p_paid_check`: to‘langan P2P'da `reservedUntil >= paidAt`.

**Unique va EXCLUDE:**

- `PaymentIntent_card_amount_pending_key`: `UNIQUE (cardId, amountTiyin) WHERE status = 'PENDING'` (provayder filtri yo‘q;
  P2P bo‘lmagan so‘rovda `cardId` NULL, NULL'lar to‘qnashmaydi).
- `PaymentIntent_user_pending_p2p_key`: `UNIQUE (userId) WHERE status = 'PENDING' AND provider = 'P2P_CARD'` — foydalanuvchida
  bitta kutilayotgan P2P so‘rov.
- `PaymentIntent_card_amount_reserved_excl`: `EXCLUDE USING gist ("cardId" WITH =, "amountTiyin" WITH =,
tsrange("createdAt", "reservedUntil") WITH &&) WHERE ("provider" = 'P2P_CARD')`.
- `payTokenHash` unique; `(userId, idempotencyKey)` unique (oldindan).

**Band summa — `reservedUntil` (H1, security-auditor topilmasi).** Faqat `PENDING` ni unique qilish yetmaydi: to‘langan
(`PAID`) yoki muddati o‘tgan (`EXPIRED`/`CANCELLED`) so‘rovning summasi grace davomida (`TOPUP_LATE_GRACE_SEC`, standart
24 soat; productionda kamida 1 kun) shu kartada band turishi kerak, aks holda takroriy yoki kech to‘lov shu summani olgan
boshqa foydalanuvchiga yozilib ketadi. Bandlik muddati ustunda, hisob bir joyda:

| Holat                   | `reservedUntil`                                                               |
| ----------------------- | ----------------------------------------------------------------------------- |
| yaratilganda            | `expiresAt + grace` (`reservedUntilAtCreation`)                               |
| `PAID` bo‘lganda        | aynan `GREATEST(eski, paidAt + (eski − expiresAt))` (`reservedUntilWhenPaid`) |
| `CANCELLED` / `EXPIRED` | o‘zgarmaydi                                                                   |

- EXCLUDE holatdan qatʼi nazar ishlaydi; ajratuvchi (API) ham, moslovchi (worker) ham bandlikni `reservedUntil > now()`
  (yoki `>= tgDate`) bilan o‘qiydi — grace hisobi boshqa joyda takrorlanmaydi. Oraliq yarim ochiq `[)`: eskisi tugagan
  paytning o‘zida yaratilgan so‘rov ruxsat etiladi, 1 ms oldin — yo‘q.
- **Tip:** `reservedUntil` boshqa vaqt ustunlari kabi `timestamp(3)` (UTC, Prisma standarti), shuning uchun `tstzrange`
  emas `tsrange`. Bitta sxemada ikki xil vaqt turi aralashtirilmaydi.
- **Partial unique (`PENDING`) EXCLUDE bilan birga saqlandi:** poygani oddiy unique xatosi (`23505`, Prisma `P2002`) bilan
  qaytaradi, EXCLUDE esa `23P01` beradi. Ajratuvchi ikkalasini ham «poyga» deb qabul qilib boshqa qo‘shimchani sinaydi.
- **Kech to‘lov:** `PAID` ga o‘tganda `reservedUntil` uzayadi. Agar summa shu orada shu kartada yangi so‘rovga berilgan
  bo‘lsa, uzaytirish EXCLUDE bilan to‘qnashardi (`23P01`). Moslovchi buni yozishdan **oldin** tekshiradi va pul yozmay
  `AMBIGUOUS` review ochadi (`note = AMOUNT_REALLOCATED`); kutilmagan `23P01` xato sifatida ishlanadi.

**Indekslar.** `(cardId, reservedUntil, amountTiyin)`: ajratuvchining «kartaning band summalari» so‘rovi
(`cardId = ? AND reservedUntil > now()`, natija `amountTiyin`) faqat indeksdan o‘qiladi va oyna bilan cheklangani uchun
tarix o‘sganda ham kichik qoladi; moslovchi shu prefiksni (`reservedUntil >= tgDate`) ishlatadi, aniq summa qidiruvini
EXCLUDE'ning GiST indeksi ham qoplaydi. `(userId, reservedUntil)`: foydalanuvchining hali band so‘rovlarini sanash
(suiisteʼmolga qarshi limitlar). Kunlik so‘rovlar soni oldindan bor `(userId, createdAt)` bilan. Rejadagi
`(cardId, status, amountTiyin)` va `(cardId, status, paidAt)` indekslari qo‘shilmadi: holatga emas, muddatga qarab o‘qiladi.

**Trigger `PaymentIntent_p2p_guard`** (`ggpin_payment_intent_guard()`, `BEFORE UPDATE`, `GG001`; faqat eski yoki yangi
`provider = P2P_CARD` qatorlar, M5 → N1/N5 → Y5):

1. O‘zgarmas: `id, userId, provider, cardId, amountTiyin, baseAmountTiyin, createdAt, expiresAt`.
2. Holat grafi `intent-state.ts` bilan bir xil: `PENDING → PAID | EXPIRED | CANCELLED`, `EXPIRED → PAID`,
   `CANCELLED → PAID`, `PAID` yakuniy (test har juftni `intentTransitionRefusal` bilan solishtiradi). Trigger bilmaydigan
   ikki qoida `assertIntentTransition` da: grace (voqea vaqti kerak) va `CANCELLED → PAID` faqat audit qilingan admin
   (aktor kerak).
3. `PAID` ga o‘tishda: `paidAt` va `reservedUntil` NOT NULL; `paidAt` ∈ [`createdAt − 5 daqiqa`; UTC `now() + 5 daqiqa`];
   `reservedUntil` chekli va **aynan** `GREATEST(OLD.reservedUntil, NEW.paidAt + (OLD.reservedUntil − OLD.expiresAt))`.
   Trigger qiymatni yozmaydi, faqat boshqasini rad etadi: kalta qiymat hali qarz bo‘lgan summani bo‘shatadi, uzun yoki
   `infinity` summani kartada abadiy band qiladi. TS formulasi (`reservedUntilWhenPaid`) shu bilan bir xil (Y1;
   `payment-intent-guard.e2e.test.ts` triggerni shu funksiya natijasi bilan sinaydi).
4. Boshqa har UPDATE'da `reservedUntil` va `paidAt` o‘zgarmaydi (masalan `EXPIRED`/`CANCELLED` ga o‘tishda).
5. Trigger tekshirmaydigan ustunlar: `payTokenHash` (token almashadi), `updatedAt`, shuningdek `purpose`, `quoteId`,
   `idempotencyKey`, `requestHash`.

- **`paidAt` nima?** `docs/05` aniq aytmaydi (bank vaqti yoki yozish vaqti), shuning uchun oraliq ikkalasini qabul qiladi:
  bank vaqti daqiqagacha kesiladi va bank soati bizdan farq qiladi, yozish vaqti esa `now()` dan oshmaydi.
- **Muddati o‘tgani:** `expireOverdueTopups` (`@repo/db`) — `PENDING → EXPIRED`, sharti `expiresAt <= now`; `reservedUntil` ga
  tegmaydi va karta qulfini olmaydi. API har o‘qish/yozishdan oldin, worker `topup-expire` sweep'i har daqiqada chaqiradi.
- **Qoldirildi (keyingi provayder):** trigger faqat P2P qatorlarni qo‘riqlaydi; P2P bo‘lmagan so‘rovda `userId` o‘zgarishi
  hozircha to‘silmagan (Click/Payme qo‘shilganda o‘sha provayder qoidalari bilan birga).

### `Payment` — tasdiqlangan to‘lov

| O‘zgarish       | Qoida                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `intentId`      | endi nullable: review'dan (so‘rovsiz) yozilgan to‘lovda yo‘q                                            |
| `userId`        | yangi, NOT NULL, FK → `User` (Restrict), indeks `(userId, createdAt)`; `User.payments` — teskari tomoni |
| `bankMessageId` | yangi, `@unique`, FK → `BankMessage`: P2P to‘lov qaysi bank xabaridan (P2P idempotentlik kaliti)        |
| `reviewId`      | yangi, `@unique`, FK → `PaymentReview`: egasi review'dan yozgan to‘lov                                  |
| `providerTxnId` | P2P'da `"<senderId>:<tgMessageId>"` (moslovchi ham, `review:credit` ham shu formatda)                   |

P2P to‘lovi darhol `CONFIRMED` (`confirmedAt` bilan) yoziladi; reversal (`payment:reverse`) `CONFIRMED → CANCELLED` va
`cancelledAt` ni yozadi.

- **CHECK:** `Payment_amount_check` (2-migratsiya, > 0); `Payment_source_check` (`intentId` yoki `reviewId` bor);
  `Payment_p2p_check` (P2P'da `bankMessageId` majburiy).
- **Unique:** `(provider, providerTxnId)`, `bankMessageId`, `reviewId`.
- **Trigger `Payment_consistency_guard`** (`ggpin_payment_consistency_guard()`, `BEFORE INSERT OR UPDATE OF intentId, userId,
provider, bankMessageId, amountTiyin`, `GG004`; m5 → N2 → Y3/Y5):
  - intent to‘lovi intent egasiniki (`intent.userId = userId`) va intent provayderiga ega (`intent.provider = provider`;
    Click to‘lovi `P2P_CARD` so‘roviga yoki aksincha — yo‘q);
  - `P2P_CARD` to‘lovi — `PARSED` `CREDIT` bank xabari, summasi xabar summasiga aynan teng (N8: `UNRECOGNIZED`/`REJECTED`
    xabar `review:credit` bilan pulga aylanmaydi, bunday pul faqat `wallet:adjust` orqali);
  - so‘rovli P2P to‘lov — so‘rovning kartasi va summasi: `intent.cardId = xabar.cardId` (xabarda karta NULL bo‘lsa mos
    kelmaydi) va `intent.amountTiyin = xabar summasi`. Shuning uchun `review:credit --intent` faqat aynan moslikda ishlaydi,
    qolgan hamma holatda `--user` (so‘rovsiz, `reviewId` bilan).
  - **Og‘ish:** kompozit FK `(intentId, userId)` o‘rniga trigger — Prisma qisman nullable kompozit relation'ni modellay
    olmaydi, xom FK esa har `migrate dev` da drift bo‘lib ko‘rinardi.
- **Trigger `Payment_immutable_guard`** (`ggpin_payment_immutable_guard()`, `BEFORE UPDATE`, `GG001`, Y2): `intentId, userId,
provider, providerTxnId, amountTiyin, bankMessageId, reviewId` INSERT'dan keyin o‘zgarmaydi (aks holda
  `TOPUP PAYMENT/<id>` yozuvi uni asoslovchi qatordan ajralib qolardi). O‘zgaruvchan: `status`, `confirmedAt`,
  `cancelledAt`, `raw`, `updatedAt`.

### `BankMessage` — bank bot xabari

Append-only (`updatedAt` yo‘q). **Xom matn bu yerda yo‘q** — faqat `textSha256` (L9); matn `BankMessageText` da.

| Ustun                     | Tur                     | Izoh                                                                                                                                                          |
| ------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`                  | `BankFeedSource`        | qaysi bank boti                                                                                                                                               |
| `senderId`, `tgMessageId` | `BigInt`                | Telegram jo‘natuvchi va xabar id; juftligi unique                                                                                                             |
| `tgDate`                  | `DateTime`              | Telegram'dagi xabar vaqti                                                                                                                                     |
| `textSha256`              | `String`                | xom matn xeshi                                                                                                                                                |
| `parseStatus`             | `BankParseStatus`       |                                                                                                                                                               |
| `rejectReason`            | `String?`               | faqat kod: `PARSE_FAILURE_REASONS` yoki `INGEST_REJECT_REASONS` (`packages/shared/src/payments/bank-parse.ts`); matn bo‘lagi, summa, karta raqami hech qachon |
| `parserVersion`           | `Int`                   |                                                                                                                                                               |
| `direction`               | `BankDirection?`        |                                                                                                                                                               |
| `amountTiyin`             | `BigInt?`               | `PARSED` da > 0                                                                                                                                               |
| `balanceAfterTiyin`       | `BigInt?`               | balans zanjiri uchun                                                                                                                                          |
| `last4`                   | `String?`               | `PARSED` da 4 raqam                                                                                                                                           |
| `cardId`                  | `String?` → `TopupCard` | qabul paytida yoziladi; NULL — karta nomaʼlum (`CARD_UNKNOWN`)                                                                                                |
| `bankTxnAt`               | `DateTime?`             | bank chop etgan amal vaqti                                                                                                                                    |
| `channel`                 | `String?`               | to‘lov kanali satri                                                                                                                                           |

- **CHECK:** `BankMessage_parsed_check` (`PARSED` da `direction`, `amountTiyin` > 0, `balanceAfterTiyin`, `last4 ~ '^[0-9]{4}$'`,
  `bankTxnAt` majburiy); `BankMessage_reason_check` (`PARSED` bo‘lmasa `rejectReason` bo‘sh emas, `UNRECOGNIZED` ham).
- **Unique:** `(senderId, tgMessageId)` — qayta o‘qilgan xabar ikki marta saqlanmaydi.
- **Indekslar:** `(cardId, tgMessageId)` — balans zanjiri; `(cardId, tgDate)` — karta sig‘imi (`cardTotals`: karta bo‘yicha
  `PARSED CREDIT` yig‘indisi `verifiedAt` dan va oy boshidan; API taqsimlovchisi, karta buyruqlari, notify renderer va
  worker — 80% alert, `ACTIVE → FULL`, kech limit oshishi — shu bitta so‘rovni ishlatadi; 7-migratsiya, D-42, D-43);
  `(createdAt)`.
- **Trigger `BankMessage_append_only`** (`ggpin_forbid_mutation()`, `BEFORE UPDATE OR DELETE`, `GG001`).
- **Trigger `BankMessage_card_guard`** (`ggpin_bank_message_card_guard()`, `BEFORE INSERT`, `GG003`; M2 → N3/N9 → Y4).
  Listener `cardId` ni xabarni INSERT qiladigan tranzaksiyada yozadi (`docs/05` §6.3); `BankMessage` append-only, noto‘g‘ri
  `cardId` tuzatilmaydi va boshqa kartaning balans zanjirini buzardi. Qoidalar: `cardId = NULL` doim mumkin; karta banki
  manbaga mos (`HUMO_BOT → HUMO`, `UZCARD_BOT → UZCARD`); `card.last4 = last4` (`last4` siz xabarga karta yozilmaydi);
  `RETIRED` karta faqat shu `(bank, last4)` da tirik karta bo‘lmasa va u `(retiredAt, id)` bo‘yicha eng oxirgi `RETIRED`
  bo‘lsa. Bank `CardBank` enum tipida solishtiriladi (`::text` emas), shuning uchun `(bank, last4)` indekslari ishlaydi.
  Mavjud bo‘lmagan karta — FK xatosi.

### `BankMessageText` — xom matn (E-25: 1 yil)

`bankMessageId` (PK + FK → `BankMessage`), `text String?`, `purgeAfter`, `createdAt`; `updatedAt` yo‘q; indeks `purgeAfter`.
`BankMessage` append-only bo‘lgani uchun matn alohida jadvalda — muddati o‘tgach o‘chiriladi. Listener
`purgeAfter = qabul vaqti + 365 kun` yozadi. Bank botining so‘zi bo‘lmagan xabar (`FOREIGN_CHAT`, `FOREIGN_SENDER`,
`NOT_BOT`) uchun qator umuman yaratilmaydi — faqat `textSha256` qoladi.

- **Trigger `BankMessageText_guard`** (`ggpin_bank_message_text_guard()`, `BEFORE UPDATE OR DELETE`, `GG001`): yagona ruxsat —
  `text` NULL bo‘lmagan qatorda uni NULL qilish, `timezone('UTC', now()) >= purgeAfter` bo‘lganda va qolgan ustunlar
  o‘zgarmagan holda. `purgeAfter` UTC `timestamp` (Prisma), shuning uchun `now()` avval UTC'ga o‘tkaziladi; aks holda
  solishtirish seans vaqt mintaqasiga bog‘liq bo‘lardi. Boshqa har UPDATE (matnni qayta yozish, NULL'dan tiklash,
  `purgeAfter` ni surish) va har DELETE rad etiladi.
- Tozalash so‘rovi trigger ruxsat beradigan shaklda bo‘lishi kerak:
  `UPDATE "BankMessageText" SET "text" = NULL WHERE "purgeAfter" <= timezone('UTC', now()) AND "text" IS NOT NULL`.
  Worker'ning kunlik `bank-text-purge` jobi (03:30 Asia/Tashkent, `payment-reconcile` navbati) aynan shu shaklda, 1000 talik partiyalarda
  (`ORDER BY "purgeAfter" LIMIT … FOR UPDATE SKIP LOCKED`) faqat `text = NULL` qiladi; orqada qolsa kunlik solishtirish `purgeOverdue` beradi.

### `BankMessageOutcome` — xabarni qayta ishlash natijasi

`bankMessageId` (`@unique`, FK), `chainStatus ChainStatus`, `outcome BankOutcome`, `paymentId` (`@unique`, FK → `Payment`),
`reviewId` (FK → `PaymentReview`, indeks N7, unique emas), `createdAt`. Bir xabar — bitta natija; bir to‘lov — bitta natija.

- **CHECK:** `BankMessageOutcome_payment_check` (`CREDITED` ⇔ `paymentId`); `BankMessageOutcome_review_check`
  (`REVIEW` ⇒ `reviewId`) (m2).
- **Trigger `BankMessageOutcome_append_only`** (`ggpin_forbid_mutation()`, `GG001`): bir marta yoziladi.
- **Trigger `BankMessageOutcome_links_guard`** (`BEFORE INSERT`, `GG005`, N4): `paymentId` nomlagan `Payment.bankMessageId` va
  `reviewId` nomlagan `PaymentReview.bankMessageId` outcome'ning o‘z `bankMessageId` siga teng. Mavjud bo‘lmagan qator FK'ga
  qoldiriladi.

### `PaymentReview` — egasi tekshiradigan navbat

| Ustun                | Tur                        | Qoida                                                                                      |
| -------------------- | -------------------------- | ------------------------------------------------------------------------------------------ |
| `kind`               | `PaymentReviewKind`        | o‘zgarmas                                                                                  |
| `status`             | `PaymentReviewStatus`      | standart `OPEN`                                                                            |
| `bankMessageId`      | `String` → `BankMessage`   | **NOT NULL** (m4: har tur bank xabarini qayta ishlashdan chiqadi, `docs/05` §6); o‘zgarmas |
| `cardId`, `intentId` | `String?` (FK)             | ko‘rsatma; o‘zgaruvchan                                                                    |
| `resolution`         | `PaymentReviewResolution?` | `RESOLVED` ⇔ bor                                                                           |
| `resolvedAt`         | `DateTime?`                | `RESOLVED` ⇔ bor                                                                           |
| `resolvedAuditLogId` | `String?` → `AuditLog`     | `RESOLVED` ⇔ bor (m3): egasi qarorining audit qatori                                       |
| `note`               | `String?`                  | kod, `REVIEW_NOTE_CODES` (`bank-parse.ts`) dan                                             |

- **Unique:** `(bankMessageId, kind)` — to‘liq idempotentlik kaliti (xabarsiz review turi yo‘q).
- **Indekslar:** `(status, createdAt)`, `cardId`, `intentId`, `resolvedAuditLogId` (N7).
- **CHECK:** `PaymentReview_resolved_check` (`RESOLVED` ⇔ `resolution` **va** `resolvedAt`; `OPEN` da ikkalasi yo‘q);
  `PaymentReview_audit_check` (`RESOLVED` ⇔ `resolvedAuditLogId`).
- **Trigger `PaymentReview_immutable_guard`** (`BEFORE UPDATE`, `GG001`, Y2): `bankMessageId` va `kind` o‘zgarmaydi.
  Holat, hal qilish maydonlari, `cardId`/`intentId`, `note` o‘zgaruvchan.
- `note` kodlari: `TITLE_UNKNOWN`, `REPARSE_MISMATCH`, `TEXT_MISSING`, `PREDECESSOR_PENDING`, `DAILY_LIMIT`,
  `NEW_ACCOUNT_DAILY_LIMIT`, `AMOUNT_REALLOCATED`, `SENDER_MISMATCH`, `TEXT_HASH_MISMATCH`, `PROCESSING_FAILED`, `LATE_STORED`,
  `MANUAL_CREDIT_SEEN` (oxirgi ikkisi `AMBIGUOUS` turi bilan, D-47).
- Yechim va audit amali: `CREDITED_USER` ← `REVIEW_CREDIT`, `IGNORED` ← `REVIEW_IGNORE`, `RETURNED_OFFLINE` ←
  `REVIEW_RETURNED_OFFLINE`, `CHAIN_ACCEPTED` ← `REVIEW_ACCEPT_CHAIN`.

### `BankFeedCursor`

`source BankFeedSource` (PK), `lastMessageId BigInt`, `createdAt`, `updatedAt`. Har manba uchun oxirgi saqlangan xabar id;
listener so‘rovi shu yerdan davom etadi. Xabar bilan bitta tranzaksiyada `INSERT … ON CONFLICT DO UPDATE SET lastMessageId =
GREATEST(eski, yangi)` bilan yoziladi: tarixni qayta ko‘rish kursorni orqaga surmaydi (DB'da trigger emas, yozuvchida).
Kursor umuman yo‘q bo‘lsa (birinchi start), tinglovchi chatning eng oxirgi xabar id’sini bitta chaqiruv bilan olib shu yerga yozadi
va undan keyingilarni o‘qiydi; eskilari kunlik qayta skanga qoladi (D-52, M2).

### `BankFeedAccount` (D-52, migratsiya `20261109165317_p4_bank_feed_account`)

`id` (cuid), `slot Int @unique @default(1)` (CHECK `slot = 1` — ko‘pi bilan bitta qator), `telegramUserId BigInt` (CHECK `> 0`),
`createdAt`; `updatedAt` yo‘q (o‘zgarmaydi). Bank-feed sessiyasi tegishli Telegram akkaunti: birinchi startda `getMe` id’si
yoziladi. Keyingi startda id farq qilsa tinglovchi lider bo‘lmaydi, heartbeat yozmaydi va `listenerStopped`
(`ACCOUNT_MISMATCH`) alerti ketadi (fail-closed). Akkaunt almashtirish hozircha qo‘llab-quvvatlanmaydi (alohida bo‘lak).

### `BankFeedAuthorization` (D-52)

`id` (cuid), `hash String @unique` (Telegram avtorizatsiya hash’ining ishorasiz o‘nlik yozuvi, CHECK faqat raqam), `appName?`,
`deviceModel?` (CHECK ≤ 128 belgi), `authCreatedAt?` (Telegram `date_created`), `createdAt` (birinchi ko‘rilgan vaqt);
`updatedAt` yo‘q (faqat qo‘shiladi). Ishchi akkauntning ma’lum sessiyalari: jadvalda yo‘q hash — yangi qurilma, BARCHA
kartalarda avtomatik yozish to‘xtaydi. Jadval bo‘sh bo‘lsa ham hammasi to‘xtaydi (`authorizationsBaseline`, jim asos yo‘q).
IP, mamlakat va hudud hech qachon saqlanmaydi. Avval Redis `bankfeed:authorizations` edi; undan voz kechildi (Redis
tozalansa asos jimgina qayta yozilardi).

### Hamyon: `User`, `Wallet`, `LedgerEntry`, `AuditLog` (DDL o‘zgarmagan)

4-faza bu jadvallarga ustun qo‘shmadi; quyidagilar 1–2-migratsiyalardan bor va endi ishlatiladi:

- **`LedgerEntry`:** `TOPUP` (+) — `PAYMENT/<Payment.id>`; `TOPUP_REVERSAL` (−) — `PAYMENT/<Payment.id>` (reversal ham shu
  to‘lovga, shuning uchun bir to‘lovga bitta reversal); `ADJUSTMENT` (±) — `ADMIN_ACTION/<AuditLog.id>`. `refType` ga DB
  CHECK yo‘q: qiymatlar `LEDGER_REF_TYPES` (`@repo/db`) bilan TS'da cheklanadi.
- **`User.purchaseFrozen`:** reversaldan keyin balans manfiy bo‘lsa `true` qilinadi (`false → true` o‘tishi alert beradi);
  faqat egasi `user:unfreeze` bilan tushiradi (D-41).
- **`Wallet`:** qator foydalanuvchi yaratilganda (`createMany … skipDuplicates`) qo‘shiladi; har pul harakati
  `lockWallet` (`SELECT … FOR UPDATE`) ostida.
- **`AuditLog`** (append-only). `actorType` matn ustun (sxema izohida `ADMIN | SYSTEM | CLI`), 4-fazada yangi qiymat — `CLI`
  (ega CLI'si) — 4-fazada DDL yo‘q; 9-fazada `AuditLog_actor_check` qo‘shildi (Migratsiya 13). CLI qatori: `actorType = 'CLI'`, `actorId = NULL`, operator `after.operator` da (OS login —
  `after.osUser`), `reason` majburiy.

  | `action`                                                                                      | `targetType`          | Kim               |
  | --------------------------------------------------------------------------------------------- | --------------------- | ----------------- |
  | `CARD_ADD`, `CARD_LIMIT`, `CARD_PAUSE`, `CARD_RESUME`, `CARD_RETIRE`, `CARD_RETIRE_EMERGENCY` | `TopupCard`           | CLI               |
  | `REVIEW_CREDIT`, `REVIEW_IGNORE`, `REVIEW_RETURNED_OFFLINE`, `REVIEW_ACCEPT_CHAIN`            | `PaymentReview`       | CLI               |
  | `WALLET_ADJUST`, `USER_UNFREEZE`                                                              | `User`                | CLI               |
  | `PAYMENT_REVERSE`                                                                             | `Payment`             | CLI               |
  | `PAYMENT_RECONCILE` (`targetId` = Toshkent kuni `yyyymmdd`)                                   | `PaymentReconcileDay` | `SYSTEM` (worker) |
  | `CARD_RETIRE_DRAINED` (DRAINING → RETIRED, `reason = RESERVATIONS_ENDED`)                     | `TopupCard`           | `SYSTEM` (worker) |

### `@repo/db` yordamchilari

Pul va karta qoidalari bitta joyda — API va worker bir xil so‘rovni ishlatadi:

- `packages/db/src/ledger/`: `lockWallet(tx, userId)` (`Wallet` qatorida `FOR UPDATE`; qator yo‘q — `WalletNotFoundError`),
  `appendLedgerEntry(tx, entry)` (takror `(refType, refId, kind)` → `P2002`, noto‘g‘ri ishora → `LedgerEntry_amount_sign_check`),
  `sumBalance(tx, userId)` (`0n` agar yozuv yo‘q). **M1:** `lockWallet` va `appendLedgerEntry` ildiz klient kelsa
  `NotInTransactionError` tashlaydi. Farqlovchi belgi — `'$connect' in tx` (Prisma 7.10.1 tranzaksiya klientida
  `$connect, $disconnect, $on, $use, $extends` yo‘q; `$transaction` esa ish vaqtida bor, shuning uchun u yaramaydi). Ikkala
  fakt `ledger.e2e.test.ts` da; Prisma yangilansa test yiqiladi. `sumBalance` ildiz klientni ham qabul qiladi.
- `packages/db/src/payments/`: `lockTopupCard` (karta advisory qulfi, faqat tranzaksiyada), `cardTotals` (karta sig‘imi,
  D-42 (1)), `expireOverdueTopups`, `usedTopupBaseSince` (kunlik limit uchun asosiy summalar: `PAID` — `paidAt` bo‘yicha,
  `PENDING` — `createdAt` bo‘yicha; D-54: so‘rovsiz review credit `Payment` — `confirmedAt` bo‘yicha, to‘liq summa), `manualCreditsSince` / `hasManualCredit` (D-47 R1: musbat `ADJUSTMENT` va `reviewId` li
  to‘lovlarning `TOPUP` yozuvlari), `AUTO_CREDIT_HORIZON_MS` (7 kun).

### Isbot

`packages/db/test/*.e2e.test.ts`: `check-constraints-topup-card`, `check-constraints-intent` (CHECK matritsalari, partial
unique'lar; m9: `PENDING` unique yolg‘iz o‘zi `P2002` beradi), `payment-intent-guard` (har ruxsat va rad, Y1 formulasi),
`payment-reservation` (H1, parallel INSERT'lar), `bank-message` (`BankMessage`, matn tozalash, karta qo‘riqchisi), `payment-review`
(review va outcome), `payment-consistency` (m5, N2, Y3, bir xabarga parallel to‘lov, `GG002` qo‘riqchisi),
`payment-immutables` (Y2), `ledger` (qulf, M1, 2^53 dan katta summa), `schema` (haqiqiy `pg_enum`); unit:
`src/payments-enums.test.ts`, `src/schema.test.ts`, `src/payments/card-lock.test.ts`.

## Migratsiya 10: 5-faza — buyurtma va yetkazish (D-56 (9))

Uch fayl; hammasi **qo‘shimcha** (ustun o‘chirilmaydi, nomi o‘zgarmaydi). `Order`, `Quote`, `FulfillmentAttempt`,
`FragmentSession` va `TonTransfer` ga hozircha yozuvchi kod yo‘q (birinchisi — 5-faza), shuning uchun mavjud qator yangi qoidani buzmaydi
va `GG002` qo‘riqchisi kerak emas. `prisma migrate diff` toza bazaga barcha uch fayl qo‘llangandan keyin "empty migration" beradi (Prisma
qisman indeks va triggerlarni ko‘rmaydi, shuning uchun ular faqat shu hujjatda).

| #   | Migratsiya                                        | Nima qiladi                                                                                                                                                 |
| --- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `20261111100000_p5_orders_fulfillment`            | enum `TonTransferStatus`; jadval `TonTransfer`; `FragmentSession.deadAt`; `Quote.providerRef` va `Order.providerRef` (`String?`, R3); oddiy indekslar va FK |
| 2   | `20261111100100_p5_orders_fulfillment_checks`     | CHECK'lar, qisman unique indekslar va immutables triggerlari (pastda)                                                                                       |
| 3   | `20261111100200_p4_bank_message_source_msg_index` | 4-faza N3: `BankMessage(source, tgMessageId)` indeksi (`storedMessage` qidiruvi; jadvaldagi unique `senderId` dan boshlanadi). Alohida fayl                 |

**SQLSTATE.** Yangi kod ochilmadi: o‘zgarmaslik buzilishi hammasi `GG001` ("o‘zgarmas qator yoki taqiqlangan holat o‘zgarishi", yuqoridagi jadval).
Xabar matni qaysi qoida buzilganini aytadi; testlar `expectGuard(..., 'immutable')` bilan tekshiradi.

### `TonTransfer` (hot wallet'ning har imzolangan tashqi xabari)

Maydonlar: `purpose` (`ORDER` | `SELFTEST`), `attemptId?` (unique, FK Restrict → `FulfillmentAttempt`), `network`, `walletAddress`, `seqno`,
`validUntil`, `toAddress`, `amountNanoTon`, `payloadHash` (sha256 hex), `extMsgHash` (unique, normalized hash), `bocBase64` (imzolangan xabar; sir
emas — qayta imzolash o‘rniga isbot), `status` (`SIGNED` → `BROADCAST` → `CONFIRMED` | `ONCHAIN_FAILED` | `BOUNCED`; yoki `EXPIRED`, `CONSUMED_UNMATCHED`; `BOUNCED` — manzil xabarni rad etib pul qaytgan, D-59 A1),
`txHash?` (unique), `txLt?`, `feeNanoTon?`, `confirmedAt?`, `createdAt`, `updatedAt`. Qator **SIGNED holatida commit qilinadi, keyin** xabar
yuboriladi: "yuborildimi?" savoliga javob xotiradan emas, zanjirdan topiladi.

- **CHECK:** `TonTransfer_purpose_check`, `_network_check` (`mainnet` | `testnet`), `_selftest_network_check` (`SELFTEST` faqat `testnet`),
  `_attempt_purpose_check` (`(purpose='ORDER') = (attemptId IS NOT NULL)`), `_values_check` (`seqno >= 0`, `amountNanoTon > 0`, `feeNanoTon` NULL yoki `>= 0`),
  `_chain_tx_check` (`CONFIRMED`/`ONCHAIN_FAILED`/`BOUNCED` ⇒ `txHash IS NOT NULL`), `_chain_lt_check` (xuddi shu uch holat ⇒ `txLt IS NOT NULL`; ilgari `_confirmed_lt_check`, faqat `CONFIRMED`; I4: `ONCHAIN_FAILED` da `txLt` keyin to‘ldirib bo‘lmaydi), `_chain_fields_check` (N7: `txHash`, `txLt`,
  `feeNanoTon`, `confirmedAt` faqat `CONFIRMED`/`ONCHAIN_FAILED`/`BOUNCED` da; `SIGNED`, `BROADCAST`, `EXPIRED` va `CONSUMED_UNMATCHED` da bo‘sh — `CONSUMED_UNMATCHED` ta’rifi bo‘yicha bizning
  tranzaksiyamiz topilmagan holat, ma’lumot uni topgan qirrada yoziladi), `_address_format_check` (`walletAddress` va `toAddress` faqat xom shakl
  `^(0|-1):[0-9a-f]{64}$`: bitta akkaunt uch yozilishda — xom, bounceable, non-bounceable — to‘siqni aylanib o‘tmasin, audit M2; workchain aynan `0` yoki `-1`, `00`/`000`/`-0` rad etiladi, N6),
  `_hash_format_check` (`extMsgHash`, `payloadHash`, `txHash` faqat `^[0-9a-f]{64}$`). Ishchi kod manzillarni chekkada xom shaklga o‘giradi. Naqshlar `@repo/shared`
  `RAW_TON_ADDRESS_PATTERN` / `TON_HASH_PATTERN` bilan bir xil (test tengligini tekshiradi); ular isbot sxemasida ham ishlatiladi.
- **Qisman unique** (har biri `network` bilan, audit F14): `TonTransfer_wallet_unresolved_key` — `(network, walletAddress) WHERE status IN
('SIGNED','BROADCAST')`: hamyonda bir vaqtda bitta hal qilinmagan xabar (DB to‘sig‘i; Redis qulfi yo‘qolsa ham ikki xabar imzolanmaydi).
  `TonTransfer_wallet_seqno_live_key` — `(network, walletAddress, seqno) WHERE status <> 'EXPIRED'`: seqno'ni faqat isbotlangan `EXPIRED` xabar bo‘shatadi.
- **Trigger `TonTransfer_guard`** (`ggpin_ton_transfer_guard()`, `BEFORE INSERT OR UPDATE`, `GG001`): INSERT faqat `SIGNED` va `purpose = ORDER` bo‘lsa — faqat `SENDING` urinishga va `PROCESSING`
  buyurtmaga (buyurtma qatori, so‘ng urinish qatori `FOR SHARE` bilan qulflanadi: refund'dan keyin uyg‘ongan worker imzolay olmaydi, audit N1 / R1); `createdAt` INSERT'da DB soatidan (`timezone('UTC', now())`) qo‘yiladi, mijoz yuborgani e’tiborsiz (L8); `EXPIRED` ga o‘tish faqat
  `now() >= validUntil + ggpin_ton_not_sent_margin_ms()` (60 s; `TON_NOT_SENT_MARGIN_MS` bilan bir xil, test tekshiradi, audit N2); imzolangan xabar (`attemptId, purpose,
network, walletAddress, seqno, validUntil, toAddress, amountNanoTon, payloadHash, extMsgHash, bocBase64`) va `createdAt` o‘zgarmaydi; `txHash`, `txLt`,
  `feeNanoTon`, `confirmedAt` bir marta yoziladi (bo‘sh bo‘lsa keyin to‘ldirish mumkin, yozilgani o‘zgarmaydi); `status` faqat `ggpin_ton_transfer_edge_allowed`
  qirralari bo‘yicha: `SIGNED → {BROADCAST, EXPIRED, CONFIRMED, ONCHAIN_FAILED, CONSUMED_UNMATCHED}`, `BROADCAST → {EXPIRED, CONFIRMED, ONCHAIN_FAILED,
CONSUMED_UNMATCHED, BOUNCED}`, `CONSUMED_UNMATCHED → {CONFIRMED}` (**`ONCHAIN_FAILED` emas**: uydirma muvaffaqiyatsiz tx noma’lum seqno'ni refund qilinadigan holatga aylantirmasin, R2a2), `EXPIRED → {CONFIRMED}` (kech topilgan tranzaksiya),
  `CONFIRMED → {BOUNCED}` (bounce kech topilgan), `ONCHAIN_FAILED` va `BOUNCED` oxirgi. `BOUNCED` ga o‘tish (ORDER transferi) faqat buyurtma `PROCESSING` yoki `NEEDS_REVIEW` bo‘lganda (buyurtma qatori `FOR SHARE`: parallel `DELIVERED` bilan poyga yo‘q): `BOUNCED` transferli buyurtma hech qachon `DELIVERED` bo‘lmaydi. Trigger `TonTransfer_no_delete` (`BEFORE DELETE`, `GG001`): qator hech qachon o‘chirilmaydi.

### Boshqa jadvallar

Ikkinchi qatlam: quyidagi qoidalarni `@repo/db` yordamchilari ham tekshiradi; DB ular chetlab o‘tilsa ham ushlab turadi. Ruxsat etilgan qirralar uchta
`IMMUTABLE` SQL funksiyada (`ggpin_order_edge_allowed`, `ggpin_attempt_edge_allowed`, `ggpin_ton_transfer_edge_allowed`); testlar ularni har juftlik bo‘yicha
`ORDER_TRANSITIONS` (`@repo/shared`) va testdagi jadval bilan solishtiradi (drift bo‘lmasin).

- **`FulfillmentAttempt`:** `FulfillmentAttempt_order_active_key` — `(orderId) WHERE status IN ('SENDING','SENT','UNKNOWN','CONFIRMED')` (buyurtmada bitta tirik
  yoki tasdiqlangan urinish: tasdiqlangandan keyin yangi to‘lov yo‘q); `FulfillmentAttempt_confirmed_ref_check` — `CONFIRMED` ⇒ `externalRef IS NOT NULL`.
  Trigger `FulfillmentAttempt_guard` (`ggpin_attempt_guard()`, `BEFORE UPDATE`, `GG001`, audit M5): `orderId, attemptNo, adapter, request, createdAt` o‘zgarmaydi;
  `externalRef` bir marta yoziladi; `status` faqat oldinga (`SENDING → {SENT, UNKNOWN, CONFIRMED, FAILED}`, `SENT → {UNKNOWN, CONFIRMED, FAILED}`,
  `UNKNOWN → {CONFIRMED, FAILED}`; `CONFIRMED` va `FAILED` oxirgi); `FAILED` ga faqat transferi yo‘q yoki `EXPIRED` bo‘lsa o‘tadi; **istisno (A4, D-59):** transfer `ONCHAIN_FAILED`/`BOUNCED`/`CONSUMED_UNMATCHED` bo‘lsa — faqat buyurtma `NEEDS_REVIEW` bo‘lganda (ya’ni `resolveNeedsReview` ichida; PROCESSING dan emas). Trigger `INSERT` ga ham ulangan (audit N1 / R1): urinish faqat `SENDING` bilan
  va faqat `PROCESSING` buyurtma uchun tug‘iladi (buyurtma qatori `FOR SHARE`); `createdAt` DB soatidan (L8); `externalRef` faqat urinish `SENDING`/`SENT`/`UNKNOWN` bo‘lganda yoziladi (`FAILED`/`CONFIRMED` urinishga yozish rad etiladi).
  `FulfillmentAttempt_no_delete`: `BEFORE DELETE` → `GG001`. **Deferred trigger `FulfillmentAttempt_confirmed_check`** (`COMMIT` da, faqat urinish `CONFIRMED` ga o‘tgan tranzaksiyada; N1, Z3, D-59): urinish `CONFIRMED` bo‘lishi uchun buyurtma shu tranzaksiyada `DELIVERED` bo‘lishi shart («urinish CONFIRMED» = «yetkazish tasdiqlandi»; `DELIVERED → REFUNDED` da urinish `CONFIRMED` qoladi va bu tekshiruvga tushmaydi); urinishning **o‘z** transferi `SIGNED`/`BROADCAST`/`CONSUMED_UNMATCHED`/`BOUNCED` bo‘lsa hech qachon, `EXPIRED`/`ONCHAIN_FAILED` bo‘lsa faqat shu tranzaksiyadagi `ORDER_REVIEW_RESOLVE` audit qatori `after.proof.kind = 'MANUAL'`, `otpVerified = true`, `operator.role = 'OWNER'` bilan (ega tizimdan tashqarida yetkazgan); transfer yo‘q yoki `CONFIRMED` bo‘lsa ruxsat.
- **`FragmentSession`:** yangi `deadAt`; `FragmentSession_status_check` (`ACTIVE` | `DEAD`); `FragmentSession_single_active_key` — `((true)) WHERE status='ACTIVE'`.
- **`Order`** (ustun qo‘shilmadi): `Order_delivered_at_check` (`DELIVERED` ⇒ `deliveredAt IS NOT NULL`); `Order_status_reason_check` (`statusReason` NULL yoki
  `ORDER_STATUS_REASONS` dagi 10 qiymatdan biri; test ro‘yxat bilan sinxronligini tekshiradi, F8); trigger `Order_status_guard` (`ggpin_order_status_guard()`,
  `BEFORE INSERT OR UPDATE`, `GG001`, F4): INSERT faqat `PAID` va buyurtma kotirovkaning hamma qotirilgan ustunlariga teng: `userId`, `productId`, `skuId`, `quantity`, `recipient`, `providerRef`, `priceTiyin`, `costCurrency`, `costMinor`, `maxCostMinor`, `fxRateId` (Y6, Z4: to‘lov mijoz tasdiqlagan odamga va ko‘rgan narxda ketadi; `Quote` da chegirma summasi yo‘q, faqat `discountCodeId`: kodsiz kotirovkada `discountTiyin` = 0 shart; kodli holat 10-bosqichda hal qilinadi); muddati o‘tgan kotirovkadan buyurtma yaratilmaydi, yozish paytidagi soat bilan (`clock_timestamp()`, R4-3, Y5 bilan bir xil); `deliveredAt` faqat `→ DELIVERED` o‘tishida guard tomonidan qo‘yiladi va keyin o‘zgarmaydi (Z1); `status` faqat `ggpin_order_edge_allowed` qirralari bo‘yicha (barcha aktorlar bo‘yicha
  `ORDER_TRANSITIONS` birlashmasi; kim olishi — ilova kodida); `FAILED`/`HELD`/`CANCELLED` ga (va `FAILED`/`CANCELLED` dan `REFUNDED` ga) o‘tish urinish `SENDING/SENT/UNKNOWN/CONFIRMED` yoki **`EXPIRED` dan boshqa har qanday** transfer
  bo‘lsa rad etiladi (H2 3-qism, audit N1). **Istisno (A4, D-59):** `ONCHAIN_FAILED`, `BOUNCED`, `CONSUMED_UNMATCHED` transferlar faqat `NEEDS_REVIEW → FAILED` va `FAILED → REFUNDED` da (resolve oqimi) to‘smaydi; `PROCESSING` dan to‘g‘ridan-to‘g‘ri, `HELD`, `CANCELLED` hamon to‘silgan; oddiy yordamchilar (`transitionOrder`, `refundFailedOrder`) uchalasini ham isbotsiz rad etadi.
  **`DELIVERED` ga** o‘tish (`PROCESSING`/`NEEDS_REVIEW` dan, Y1/L5): kamida bitta `CONFIRMED` urinish, hal bo‘lmagan urinish yo‘q, har transfer `CONFIRMED`/`EXPIRED`/`ONCHAIN_FAILED` (`BOUNCED`, `CONSUMED_UNMATCHED`, jonli transfer bo‘lsa rad); guard `deliveredAt` ni DB soatidan o‘zi qo‘yadi (Y11). **`DELIVERED → REFUNDED`** (admin): jonli urinish yoki `SIGNED`/`BROADCAST`/`CONSUMED_UNMATCHED`/`BOUNCED` transfer bo‘lsa rad (`CONFIRMED` urinish/transfer rad etmaydi). Uch **deferred constraint trigger** (R4, A4, `COMMIT` da):
  `Order_refund_ledger_check` (`REFUNDED` ⇒ `LedgerEntry(REFUND, ORDER, <orderId>)` mavjud, **summa = `priceTiyin − discountTiyin`, `userId` = buyurtma egasi**: L6), `Order_review_audit_check` (`NEEDS_REVIEW → FAILED|DELIVERED` ⇒ `AuditLog(action='ORDER_REVIEW_RESOLVE',
targetType='Order', targetId=<orderId>)` mavjud) va `Order_special_transfer_check` (buyurtma `FAILED` yoki `FAILED → REFUNDED` bo‘lsa va `ONCHAIN_FAILED`/`BOUNCED`/`CONSUMED_UNMATCHED` transferi bo‘lsa, har biri uchun audit qatori: `after.proof.kind` holatga mos `TON_NOT_DEBITED`/`TON_BOUNCED`/`TON_UNMATCHED_RESOLVED`, `after.proof.transferId` shu transfer, `after.otpVerified = true`, `after.operator.role = 'OWNER'`; `BOUNCED` uchun `after.proof.returnTxHash` bo‘sh emas, `BOUNCED`/`ONCHAIN_FAILED` uchun `after.proof.txHash`/`txLt` transfer qatoridagilarga teng, `CONSUMED_UNMATCHED` uchun `after.operator.type = 'CLI'` va `consumingTxHash` bo‘sh emas: I-1, Z2). Audit qatori iz, chegara emas (I1): isbotni zanjir ma’lumotiga bog‘laydigan helper. `AuditLog_review_return_tx_key` — qisman unique ifoda indeksi `((after->'proof')->>'returnTxHash') WHERE action = 'ORDER_REVIEW_RESOLVE'`: bitta bounce bitta refund (yangi ustun emas; R2e); xuddi shu shaklda `AuditLog_review_consuming_tx_key` — `consumingTxHash` bo‘yicha (bitta topilma bitta refund, Z5). Trigger
  `Order_immutable_guard` (`ggpin_order_immutable_guard()`, `GG001`): `id` (11-migratsiyadan beri), `number, createdAt, userId, quoteId, productId, skuId, quantity, recipient, providerRef, priceTiyin,
discountTiyin, costCurrency, costMinor, maxCostMinor, fxRateId, idempotencyKey, requestHash` o‘zgarmaydi; `status`, `statusReason`, `deliveredAt` o‘zgaradi.
- **`providerRef` (R3):** `Quote.providerRef` va `Order.providerRef` — qabul qiluvchining provayderdagi id'si (`String?`). Kotirovkada INSERT paytida yoziladi, buyurtmaga yaratilganda ko‘chiriladi;
  ikkalasi ham o‘zgarmas (NULL → qiymat ham rad etiladi). Ichki maydon: API javobiga va logga chiqmaydi (`docs/04` o‘zgarmadi).
- **`search_path` (audit N5):** shu migratsiyadagi har bir `ggpin_*` funksiya va 4-faza qo‘riqchilari (`ALTER FUNCTION ... SET search_path = public, pg_temp`; tanalari o‘zgarmadi) `public, pg_temp`
  bilan ishlaydi, jadval nomlari `public.` bilan to‘liq yoziladi: sessiya ochgan TEMP jadval qo‘riqchini aldamaydi. Test barcha `ggpin%` funksiyalarni `pg_proc` dan tekshiradi.
- **`Quote`:** trigger `Quote_immutable_guard` (`ggpin_quote_immutable_guard()`, `GG001`): narx, tannarx, `maxCostMinor`, qabul qiluvchi, `providerRef`, egasi, `expiresAt`,
  `costSnapshotId`, `fxRateId`, `discountCodeId` va `createdAt` o‘zgarmaydi; `usedAt` faqat `NULL → vaqt` (bir marta), keyin tozalab ham, o‘zgartirib ham bo‘lmaydi,
  va faqat `clock_timestamp() <= expiresAt` bo‘lsa qo‘yiladi (`timezone('UTC', clock_timestamp())`: ustun — UTC, zonasiz; yozuv paytidagi haqiqiy vaqt — `now()` tranzaksiya boshi bo‘lib, uzoq tranzaksiyada muddati o‘tgan kotirovkani o‘tkazib yuborardi, Y5) (muddati o‘tgan kotirovka ishlatilmaydi; xarid tranzaksiyasi buni o‘zi ham tekshiradi, bu — zaxira).
- **Eski testlar:** 2–3-migratsiya CHECK'lari (`Order_amounts_check`, `Order_discount_check`, `Quote_amounts_check`, `Quote_cost_currency_check`) va `Order.fxRateId` FK
  testi ilgari UPDATE bilan tekshirilardi; endi shu ustunlar o‘zgarmas, shuning uchun o‘sha yomon qiymatlar INSERT bilan beriladi (xuddi shu CHECK/FK).
  `(adapter, externalRef)` testida ikkinchi urinishlar `FAILED` qilindi. Buyurtma endi faqat `PAID` bo‘lib tug‘iladi va holatlarga qonuniy yo‘l bilan boradi
  (`order-fixtures.ts` dagi `walkTo`); transferlar `SIGNED` bilan yaratilib, keyin ko‘chiriladi.

### M4 (3-faza review): yetkazish marshrutni qayerdan biladi

Sxema darajasida **yangi ustun kerak emas**: `Order.quoteId` → `Quote.costSnapshotId` → `CostSnapshot.adapter` kotirovka qaysi adapter tannarxidan
narxlanganini aytadi (`CostSnapshot` o‘zgarmas, trigger bilan; `Quote.costSnapshotId` NOT NULL, FK Restrict). `Order.costCurrency` / `maxCostMinor` shu
adapterning valyutasida. Qoida (S4 tekshiradi, `docs/06`): router tanlagan adapterning valyutasi `Order.costCurrency` dan farq qilsa, adapter bu buyurtma
uchun yaroqsiz — buyurtma HELD (`NO_ADAPTER`). **5-bosqichda valyutalararo taqqoslash yo‘q**: buyurtma bitta `fxRateId` snapshot'ini (bitta juftlik)
saqlaydi, u boshqa valyutani halol konvertatsiya qila olmaydi (3-faza review M4 ning dastlabki taklifi — «o‘z `fxRateId`'si bilan konvertatsiya» —
amalga oshmaydi; review F3). `exceedsCostCeiling` ham valyuta farq qilsa `MoneyError` tashlaydi. Narx kitobi (API) tomonidagi qism (kotirovka birinchi
yoqilgan route adapteri snapshot'laridan narxlansin) S2 da.

### `@repo/db` yordamchilari (5-faza)

`packages/db/src/orders/` (hammasi tranzaksiyada; ildiz klient `NotInTransactionError`). Qulf tartibi hamma joyda bir xil: **hamyon → buyurtma qatori → urinish → transfer** (R8; yordamchilar, SQL qo‘riqchilari, worker). `docs/06` «5-faza S1» bo‘limiga qarang.

- `transitionOrder(tx, {orderId, from, to, actor, actorRef?, note?, reason?})` — oddiy qirralar uchun `Order.status` yozuvchisi: `assertTransition` + CAS
  (`UPDATE … WHERE id AND status = from`; 0 qator → `StaleOrderStateError`) + shu tranzaksiyada `OrderEvent` (`SYSTEM` | `RECONCILER` | `ADMIN:<id>`).
  **Ikki qirra bu yerda yopiq** (`RestrictedTransitionError`, audit H2): NEEDS_REVIEW dan chiqish (faqat `resolveNeedsReview`) va REFUNDED ga kirish
  (faqat refund yordamchilari). Cheklanmagan yozuvchi (`applyTransition`) paket indeksidan eksport qilinmaydi. FAILED/HELD ga o‘tish qulf ostida buyurtmaning
  o‘z qatorlari bilan tekshiriladi: SENDING/SENT/UNKNOWN/CONFIRMED urinish yo‘q va har TON transfer `EXPIRED` bo‘lishi shart, aks holda `LivePayoutError`; `CANCELLED` ga o‘tish ham shu tekshiruvdan o‘tadi (va hamyon qulfi oldin olinadi).
  HELD/NEEDS_REVIEW/FAILED ga o‘tishda `reason` majburiy (tip va runtime), `admin` aktori uchun `actorRef` majburiy. Sabab `QUEUED`/`PROCESSING`/`DELIVERED`
  ga o‘tishda tozalanadi, boshqalarda (CANCELLED, REFUNDED) saqlanadi. `DELIVERED` ga o‘tish ham qulf ostida tekshiriladi: kamida bitta `CONFIRMED` urinish, hal bo‘lmagan urinish yo‘q, har transfer `CONFIRMED`/`EXPIRED`/`ONCHAIN_FAILED`, aks holda `DeliveryNotProvenError` (Y1, L5); `deliveredAt` ni DB guard'i DB soatidan qo‘yadi (Y11).
- `refundFailedOrder(tx, {orderId, actor, actorRef?, note?})` — `lockWallet` → buyurtma qatori qulfi → holatni o‘qish → `FAILED→REFUNDED` + `REFUND`
  (`ORDER/<orderId>`). `REFUNDED` bo‘lsa — `ALREADY_REFUNDED` (yozuvsiz); P2002 ushlanmaydi (xato tranzaksiyani buzadi), unique — zaxira to‘siq. Qulf ostida
  yana tekshiradi: jonli to‘lov yo‘q (`LivePayoutError`) va summa **ledger'dan** olinadi: buyurtmaning o‘z `PURCHASE` yozuvi bo‘lishi shart
  (`PurchaseEntryMissingError`) va `priceTiyin − discountTiyin` ga teng bo‘lishi shart (`PurchaseEntryMismatchError`). `actor` faqat `system` | `admin`
  (jadval `FAILED→REFUNDED` ni `reconciler` ga bermaydi). `statusReason` saqlanadi.
- `failAndRefundOrder(tx, {orderId, from: 'PROCESSING' | 'HELD', reason, actor, …})` — avval `lockWallet`, keyin `→FAILED` va refund bitta chaqiruvda
  (qulf tartibini buzib bo‘lmaydi). Yetkazish va HELD muddati tugashi uchun tavsiya etilgan yo‘l.
- (D-59 4-raund) `TON_TX`/`FRAGMENT_STATUS` faqat **tirik** urinishni qabul qiladi; `TON_UNMATCHED_RESOLVED` faqat `type: 'CLI'` (`ACTOR_MISMATCH`); `type: 'ADMIN'` da `AdminUser` `FOR SHARE` bilan o‘qiladi (qulf tartibi: AdminUser → hamyon → buyurtma → urinish → transfer); `deliveryProblem` urinishning o‘z transferi qoidasini DB bilan bir xil qo‘llaydi; `CONSUMING_TX_REUSED` yangi `ReviewProofError` kodi.
- `resolveNeedsReview(tx, {orderId, to, proof, resolver})` (soat parametri yo‘q: DB soati ishlatiladi; testlar ichki `resolveNeedsReviewAt` orqali soat beradi, u paket `exports` idan tashqarida) — NEEDS_REVIEW dan **yagona chiqish**. `resolver` — ishonchli parametr
  (`{kind:'reconciler'}` | `{kind:'operator', type: 'ADMIN'|'CLI', id, ip, osUser, otpVerified}`): **`role` maydoni yo‘q** (L3) — `type: 'ADMIN'` da helper `AdminUser` ni tranzaksiya ichida o‘qiydi (mavjud, faol, `OWNER`; aks holda `OWNER_REQUIRED`), `CLI` — eganing o‘z CLI'si (OWNER). Hamma maydon `typeof` bilan tekshiriladi: `id` matn va bo‘sh emas, `ip`/`osUser` matn yoki `null`, `otpVerified` mantiqiy (aks holda `OPERATOR_REQUIRED`; `"yes"` yoki `1` o‘tmaydi, L2); aktor isbot JSON'idan olinmaydi.
  `NeedsReviewProofSchema` + `proofJustifies` dan keyin isbot qulf ostida buyurtmaning o‘z urinishlari va TON transferlariga **bog‘lanadi** (`docs/06` «isbot turlari»): `TON_TX` — `CONFIRMED` transfer, `txHash`/`lt`/`extMsgHash`/`walletAddress` teng; `TON_NOT_SENT` — `EXPIRED` transfer, `seqno`/`validUntil` teng, DB soati `validUntil + TON_NOT_SENT_MARGIN_MS` dan o‘tgan, `checkedAt <= now`;
  `TON_NOT_DEBITED` (`ONCHAIN_FAILED`, A2), `TON_BOUNCED` (`BOUNCED`, A1: qaytgan summa `[yuborilgan − TON_BOUNCE_FEE_MAX_NANO, yuborilgan]`, `returnLt > txLt`, `returnTxHash` yangi va bizning tx emas) va `TON_UNMATCHED_RESOLVED` (`CONSUMED_UNMATCHED`, A3) — faqat OWNER + OTP, boshqa transferlar `EXPIRED`, boshqa tirik/`CONFIRMED` urinish yo‘q; `FRAGMENT_STATUS` (faqat operator; urinish transferi `EXPIRED` bo‘lmasin) va `TON_TX` — bog‘langan urinish tirik yoki `CONFIRMED`, boshqa hal bo‘lmagan urinish yo‘q (N3, R5);
  `MANUAL` — faqat operator, OWNER + OTP, ikkala chiqish; FAILED ga faqat `EXPIRED` transferlar bilan, `CONFIRMED` urinishsiz va transfersiz `SENDING` urinish `lockDuration + margin` dan eski bo‘lsa. **`DELIVERED` chiqishi** urinishni `CONFIRMED` qilib yopishi va yetkazish qoidasini (`deliveryProblem`) bajarishi shart. Mos kelmasa `ReviewProofError` (`INVALID`, `WRONG_KIND`, `OPERATOR_REQUIRED`, `ACTOR_MISMATCH`, `OWNER_REQUIRED`, `RETURN_TX_REUSED`, `MISMATCH`, `LIVE_PAYOUT`), hech narsa yozilmaydi.
  Bitta tranzaksiyada: tegishli hal bo‘lmagan urinish yopiladi (CONFIRMED yoki FAILED), CAS o‘tish (FAILED da sabab saqlanadi), FAILED bo‘lsa refund, **oxirida**
  `AuditLog(ORDER_REVIEW_RESOLVE)`: `after = {proof, resolver, operator: {type, id, role: 'OWNER'}, osUser, otpVerified, refund:{amountTiyin, ledgerEntryId}}`, `before = {status, statusReason}`,
  `reason` = isbot sababi, `ip`. CLI qatorida `actorId` NULL (D-46), `ADMIN` da operator id. Natijada `securityAlert: 'tonWalletCompromised' | null` (`SENT_ELSEWHERE`): chaqiruvchi (S10 CLI) commit'dan keyin kritik alert chiqaradi. OTP'ni tekshirish S10 da
  (`requireOwnerConfirmation`); bu yerda faqat natija (`otpVerified`) saqlanadi va talab qilinadi. `TonTransfer` qatori yopilmaydi (isbot allaqachon shu holatni talab qiladi).
  Interpretatsiya: `MANUAL → FAILED` da «SIGNED/BROADCAST/CONFIRMED/ONCHAIN_FAILED/BOUNCED/CONSUMED_UNMATCHED» transfer hamda CONFIRMED urinish rad etiladi;
  hal bo‘lmagan (SENDING/SENT/UNKNOWN) urinishni esa shu operator isboti yopadi, aks holda NEEDS_REVIEW buyurtmani qo‘lda qaytarib bo‘lmas edi.
- Isbot: `packages/db/test/check-constraints-ton-transfer.e2e.test.ts`, `check-constraints-orders.e2e.test.ts` (har CHECK, qisman unique va trigger: qabul va rad),
  `order-helpers.e2e.test.ts` (CAS, poyga), `order-refund.e2e.test.ts` (refund idempotentligi, parallel refund, atomiklik), `order-guards.e2e.test.ts` (yopiq qirralar,
  jonli to‘lov matritsasi), `order-ledger-reason.e2e.test.ts` (ledger'dan summa, sabab va operator majburiy), `needs-review-resolve.e2e.test.ts`,
  `needs-review-binding.e2e.test.ts`, `needs-review-binding-more.e2e.test.ts` (isbot buyurtmaga bog‘lanishi: har nomuvofiqlik rad etiladi).
  DB zaxira himoyasi (B guruhi): `order-status-guard.e2e.test.ts` (Order qirralari har juftlik bo‘yicha, INSERT faqat PAID, jonli to‘lov to‘sig‘i, `statusReason` CHECK va sinxronlik),
  `ton-transfer-guard.e2e.test.ts` (SIGNED bilan tug‘ilish, holat mashinasi har juftlik, bir marta yoziladigan maydonlar, DELETE), `fulfillment-attempt-guard.e2e.test.ts`
  (bitta tirik urinish, oldinga yuruvchi holat, FAILED uchun transfer sharti, bir marta yoziladigan `externalRef`, DELETE).
  Ikkinchi raund: `payout-race.e2e.test.ts` (ikki `pg` ulanishi, ikkala tartib: refund bilan parallel urinish/transfer INSERT), `payout-insert-guards.e2e.test.ts` (INSERT qoidalari, 60 s margin,
  chain maydonlari), `order-deferred-guards.e2e.test.ts` (R4, `search_path`, `providerRef`), `needs-review-bounced.e2e.test.ts` (TON_BOUNCED, A1), `needs-review-onchain-failed.e2e.test.ts` (TON_NOT_DEBITED, A2), `needs-review-unmatched.e2e.test.ts` (TON_UNMATCHED_RESOLVED, A3), `needs-review-owner-gate.e2e.test.ts` (L2, L3, L4, Y4: resolver, rol, OTP), `order-delivery-guard.e2e.test.ts` (Y1, L5, Y11), `db-clock-and-quote.e2e.test.ts` (L1, L8, Y5, Y6), `payout-race-helpers.e2e.test.ts` (RA1, RA2, RA4, I5), `needs-review-clock.e2e.test.ts` (soat, yosh
  SENDING urinish, `resolver.id`), `order-status-guard-onchain.e2e.test.ts` (ONCHAIN_FAILED istisnosi, REFUNDED tekshiruvi). Qoidasi buzilgan holatlar (DB rad etadigan qatorlar) yordamchilar ham rad
  etishini isbotlash uchun `order-fixtures.ts` dagi `force*`/`bypassingGuards` bilan quriladi (`session_replication_role = replica`, tranzaksiyaga lokal).

## Migratsiya 11: buyurtma va uning PURCHASE debeti (D-60 (1))

`20261113120000_p5_order_purchase_ledger_check` — faqat SQL (`schema.prisma` o‘zgarmadi), **qo‘shimcha**: ikki funksiya va ikki deferred
constraint trigger, `Order` o‘zgarmaslik funksiyasiga `id` va `Order_no_delete` triggeri (pastda); ustun, indeks va qator o‘zgarmaydi. Triggerlar faqat INSERT da ishlaydi, eski qatorlar qayta tekshirilmaydi. Sabab (5-faza S2 auditi M1):
`REFUNDED` o‘z REFUND yozuvisiz bo‘lmaydi (`Order_refund_ledger_check`), PURCHASE esa DB da buyurtmaga bog‘lanmagan edi — kod xatosi debetsiz buyurtma
va keyin to‘liq refund orqali pul yaratishi mumkin edi.

- **`Order_purchase_ledger_check`** (`ggpin_order_purchase_ledger_check()`, `AFTER INSERT ON "Order"`, `DEFERRABLE INITIALLY DEFERRED`, `GG001`):
  `COMMIT` da yangi buyurtmaning `LedgerEntry(kind = PURCHASE, refType = ORDER, refId = <orderId>)` yozuvi bo‘lishi shart — **`userId` = buyurtma egasi,
  `amountTiyin = −(priceTiyin − discountTiyin)`**. «Ko‘pi bilan bitta» — `(refType, refId, kind)` unique indeksi. Narx va chegirma o‘zgarmas
  (`Order_immutable_guard`), shuning uchun INSERT paytidagi tekshiruv yetarli.
- **`LedgerEntry_purchase_order_check`** (`ggpin_ledger_purchase_order_check()`, `AFTER INSERT ON "LedgerEntry"` faqat `kind = PURCHASE`, deferred, `GG001`):
  PURCHASE yozuvi faqat `refType = ORDER` bilan, `refId` — shu `userId` ning mavjud buyurtmasi va summasi o‘sha buyurtma narxi (`−(price − discount)`).
  Buyurtmasiz, boshqa foydalanuvchining yoki boshqa summadagi PURCHASE yo‘q (oldingi tranzaksiyada yozilgan buyurtma uchun ham).
- Ishora xatosi (`LedgerEntry_amount_sign_check`) INSERT paytida, bular esa `COMMIT` da. Xabar matni buzilgan qoidani aytadi; `session_replication_role = replica`
  ularni ham o‘chiradi (faqat testlar, `bypassingGuards`).
- Ilova: xarid (`POST /orders`) Order(PAID) va PURCHASE ni bitta tranzaksiyada yozadi, debet saqlangan buyurtma qatoridan hisoblanadi
  (`totalAfterDiscount(order.priceTiyin, order.discountTiyin)`). Test fixture’lari ham buyurtmani PURCHASE bilan bitta tranzaksiyada yaratadi
  (`packages/db/test/factories.ts` `createOrder`); qoidani buzgan holat faqat `bypassingGuards` / `unguarded` bilan quriladi.
- Isbot: `packages/db/test/order-purchase-ledger-check.e2e.test.ts` — debetsiz, 1 tiyinlik, boshqa `userId`, chegirmani hisobga olmagan, ikki PURCHASE,
  buyurtmasiz va `refType` boshqa PURCHASE rad etiladi; to‘g‘ri juftlik (chegirmali ham) o‘tadi.
- **`Order.id` o‘zgarmas** (S2 qayta audit N1): xuddi shu migratsiya `ggpin_order_immutable_guard()` ni `CREATE OR REPLACE` qiladi — 1-migratsiya
  (`p5_orders_fulfillment_checks`) ro‘yxatiga `id` qo‘shiladi, qolgani so‘zma-so‘z. Sabab: buyurtmani boshqa id ga ko‘chirib, eski id ostida debetsiz
  yangi buyurtma yozish bitta debetga ikki refund berar edi (D11b). Endi qayta kalitlash `… is immutable` (`GG001`) bilan rad etiladi.
- **Trigger `Order_no_delete`** (`ggpin_order_no_delete_guard()`, `BEFORE DELETE ON "Order"`, `GG001`, review N6): buyurtma hech qachon o‘chirilmaydi
  (`Order … is never deleted`) — u xarid va uning ledger yozuvlarining yozuvi. Ilova kodida `Order` DELETE yo‘q; test tozalash `TRUNCATE` ishlatadi,
  u qator triggerini ishga tushirmaydi. Trigger FK tekshiruvidan oldin ishlaydi, shuning uchun `OrderEvent → Order` `Restrict` endi `pg_constraint`
  orqali tekshiriladi (`constraints.e2e.test.ts`).
- Isbot: `packages/db/test/order-identity-guard.e2e.test.ts` — id UPDATE (klient va SQL), D11b ssenariysi (balans boshlang‘ich qiymatga qaytadi,
  bitta refund), bolasiz va REFUNDED buyurtma DELETE / `deleteMany` / SQL `DELETE` rad etiladi, `TRUNCATE` ishlaydi.

## Migratsiya 12: kirim va refund o‘z sababiga bog‘lanadi, karta cheki (P11-S6-C)

`20261128100000_p11_ledger_links` — SQL va `schema.prisma` da bitta yangi enum qiymati (`PaymentReviewKind.CARD_LIMIT`), **qo‘shimcha**: 4 funksiya, 5 deferred constraint trigger,
1 qisman unique indeks va 1 enum qiymati; ustun va qator o‘zgarmaydi, triggerlar faqat yangi qatorlarda ishlaydi (eski qatorlar qayta tekshirilmaydi). Sabab: P11-S6
production rollari (`deploy/postgres/grants.sql`) har workerga faqat bitta turdagi kirim yozishni beradi; o‘g‘irlangan worker ulanishi pul yarata
olmasligini shu tekshiruvlar ta’minlaydi (code review M1, security audit H-1/H-2, M-1; ega 2026-11-27 va 2026-11-29). Hammasi `COMMIT` da,
chaqiruvchi huquqi bilan (`SECURITY INVOKER`) va `SET search_path = public, pg_temp` bilan ishlaydi.

- **`Payment_intentId_confirmed_key`** — `UNIQUE ("intentId") WHERE status = 'CONFIRMED' AND "intentId" IS NOT NULL`: bitta so‘rovga ko‘pi bilan
  bitta CONFIRMED to‘lov. Bekor qilingan (reversal, `CANCELLED`) to‘lov sanalmaydi; reversal’dan keyin bankfeed yangi CONFIRMED yoza olmasligini
  `grants.sql` dagi `payment_insert_bankfeed` siyosati ta’minlaydi (so‘rov `PAID` qoladi, `PAID` dan chiqish yo‘q).
- **`LedgerEntry_topup_payment_check`** (`ggpin_ledger_topup_payment_check()`, `AFTER INSERT ON "LedgerEntry"` faqat `kind = TOPUP`, `GG001`):
  TOPUP faqat `refType = PAYMENT`, `refId` — o‘sha `userId` ning aynan shu summadagi CONFIRMED to‘lovi.
- **`LedgerEntry_refund_order_check`** (`ggpin_ledger_refund_order_check()`, faqat `kind = REFUND` va `refType = ORDER`, `GG001`): `refId` —
  o‘sha foydalanuvchining `REFUNDED` buyurtmasi, summa `priceTiyin − discountTiyin`. Admin qisman refundlari (`ADMIN_ACTION/<AuditLog.id>`) tegilmaydi.
- **`Order_delivered_refund_audit_check`** (`ggpin_order_delivered_refund_audit_check()`, `AFTER UPDATE OF status ON "Order"`, faqat
  `DELIVERED → REFUNDED`, `GG001`): shu tranzaksiyada (`xmin`) yozilgan, `actorType` ADMIN yoki CLI bo‘lgan `ORDER_REFUND` audit qatori shart.
  Action nomi — shared `ORDER_REFUND_AUDIT_ACTION` (`packages/shared/src/orders/order-effects-plan.ts`); `packages/db` unit testi
  (`order-refund-audit-action.test.ts`) migratsiyadagi literal bilan tengligini ushlab turadi. p9 S10 refundlari shu nomni yozadi.
- **Karta cheki** — `Payment_card_cap_check` (`AFTER INSERT`) va `Payment_card_cap_update_check` (`AFTER UPDATE OF status`, boshqa holatdan
  CONFIRMED ga), funksiya `ggpin_payment_card_cap_check()`, `GG006` (ega 2026-11-29, SA M-1 (2)): faqat **avtomatik** kirim uchun
  (`provider = P2P_CARD`, `status = CONFIRMED`, `reviewId IS NULL` — matcher’niki). Kartaning (to‘lov bank xabarining `cardId` si, bo‘lmasa
  so‘rovniki) barcha CONFIRMED P2P_CARD to‘lovlari yig‘indisi — review orqali yozilganlari ham — `TopupCard.receiveLimitTiyin` dan oshmasligi
  shart. Review orqali operator yozgan pul cheklanmaydi (ega: «operator qo‘lda yozadi»), lekin yig‘indiga kiradi. Funksiya kartaning advisory
  lock’ini oladi (`topupCardLockKey`, matcher uni allaqachon ushlab turadi — qayta kirish mumkin), shuning uchun bir kartadagi ikki avtomatik
  kirim navbat bilan sanaladi — faqat READ COMMITTED da: REPEATABLE READ yoki SERIALIZABLE tranzaksiyadagi avtomatik kirim (snapshot
  lock’dan oldin olingan, parallel kirimni ko‘rmaydi; SSI faqat ikkala tranzaksiya SERIALIZABLE bo‘lsa ushlaydi) `GG006` bilan rad etiladi
  (SA C2-1 / C2-1r, round 6–7). Matcher xuddi shu yig‘indini (`confirmedCardCreditTiyin`, `packages/db/src/payments/card-confirmed.ts`) karta
  lock’i ostida oldindan tekshiradi va oshadigan pulni (kech to‘lov ham) review `CARD_LIMIT` ga yuboradi (ega 2026-11-29). DB cheki ikkinchi
  chiziq: poyga yoki soxta worker yozuvi `COMMIT` da rad etiladi, matcher job’i urinishlardan keyin fail-closed bo‘ladi (review
  `UNRECOGNIZED/PROCESSING_FAILED`, karta pauza, alert), xabar yo‘qolmaydi. Band (to‘lanmagan) summalar so‘rov darajasida karta sig‘imiga
  sanaladi (D-42, D-45), DB cheki esa faqat tasdiqlangan pulni sanaydi.
- **`PaymentReviewKind.CARD_LIMIT`** — `ALTER TYPE ... ADD VALUE` migratsiya oxirida; migratsiyaning o‘zida bu qiymat ishlatilmaydi (PostgreSQL
  qo‘shilgan qiymatni o‘sha tranzaksiyada ishlatishga yo‘l qo‘ymaydi).
- **`session_replication_role = replica`** bu triggerlarni ham (hamma triggerlar kabi) o‘chiradi — faqat test fixture’lari (superuser kerak).
  Production rollari bu parametrni o‘zgartira olmaydi; `deploy/postgres/verify-roles/` `pg_parameter_acl` da birorta GRANT bo‘lsa va trigger `tgenabled <> 'O'`
  bo‘lsa FAIL beradi.
- **Raqamlash:** main’da 12 = shu migratsiya; p9 = 13 va 14; p10 va p5 merge paytida keyingi raqamlarni oladi.
- Isbot: `packages/db/test/ledger-links.e2e.test.ts`, `order-delivered-refund-audit.e2e.test.ts`, `payment-card-cap.e2e.test.ts` (limit ichida /
  aynan limit / oshsa GG006 / review kirimlari sanaladi va o‘zi rad etilmaydi / CANCELLED sanalmaydi / boshqa karta / lock bilan poyga); rollar
  bilan — S6-C smoke (vaqtinchalik; repo testlari S6-D da).

## Migratsiya 13: bitta to‘lov havolasi — bitta jonli transfer (5-faza S8 2-tur, SA M-2)

`20261130120000_p5_ton_transfer_payload_unique` — faqat SQL, **qo‘shimcha**: bitta qisman unique indeks; ustun, qator, enum o‘zgarmaydi.
`schema.prisma` da faqat izoh (Prisma qisman indeksni e’lon qila olmaydi). Ega roziligi 2026-11-30.

```sql
CREATE UNIQUE INDEX "TonTransfer_order_payloadHash_active_key" ON "TonTransfer" ("payloadHash")
  WHERE "purpose" = 'ORDER' AND "status" NOT IN ('EXPIRED', 'ONCHAIN_FAILED');
```

- Sabab: Fragment havolasining payload’i (ichida so‘rov id’si bilan) bitta xaridga tegishli; ikki jonli ORDER transferida bitta payload —
  bitta havola ikki marta to‘lanadi, Fragment esa bir marta yetkazadi. Worker buni SENDING commit’ida buyurtma qulfi ostida tekshiradi
  (`ton-duplicate-payload.ts`, urinish `request.tonPayloadHash`); bu indeks shu tekshiruvdan birga o‘tib ketgan ikki buyurtma uchun to‘siq:
  ikkinchi imzo tranzaksiyasi indeksga uriladi, rollback — xabar hech qayerga ketmaydi, TON moduli `DUPLICATE_PAYLOAD` bilan HELD qiladi
  (`ton-db-errors.ts` `isOrderPayloadDuplicate`).
- **Bitta payload hash — bitta buyurtma** (bosh sessiya qarori, S8 2-tur delta qayta ko‘rigi). Worker tekshiruvi boshqa buyurtmaning shu hash’li
  har qanday urinishini yoki ORDER transferini **holatidan qat’i nazar** to‘sadi (`EXPIRED` kech faktli ham, faktsiz ham, `ONCHAIN_FAILED`,
  FAILED urinish ham): kech fakt 72 soatlik oynada keyin chiqishi mumkin, «hozir isbotlangan» — «to‘lanmagan» emas; ikki buyurtmada bir
  payload’ning qonuniy sababi yo‘q, ortiqcha to‘sish narxi faqat HELD. `EXPIRED` dan keyingi qayta imzo faqat **o‘sha buyurtmada**: indeks
  `EXPIRED` va `ONCHAIN_FAILED` ni o‘tkazib yuboradi, o‘sha buyurtmaning oldingi to‘lovlarini imzo gate’i hal qiladi (`earlierLivePayout`,
  `expiredProvenUnsent`: kech faktsiz `EXPIRED` gina isbotlangan). `SELFTEST` (testnet o‘z-o‘zini tekshirish) indeksdan tashqarida. Qolgan
  holatlar (`SIGNED`, `BROADCAST`, `CONFIRMED`, `CONSUMED_UNMATCHED`, `BOUNCED`) indeksda sanaladi.
- Worker tekshiruvi ikki joyda: SENDING commit’ida va imzo tranzaksiyasida (imzodan oldin, `ton-order-sign-checks.ts`). Ikkinchisi bir vaqtdagi
  ikki SENDING commit’ini ushlaydi — commit tartibi tufayli (har buyurtmaning urinishi imzo tranzaksiyasidan oldin commit qilinadi, shuning
  uchun keyin tekshirgan buyurtma birinchisining urinishini ko‘radi; hamyon soniga bog‘liq emas, docs/06 «Bitta havola»). Fragment `reqId`
  (`request.fragment.reqId`) ham xuddi shunday ikkinchi kalit (delta CR №2, indekssiz). Uchinchi kalit — payload izohidagi Fragment Ref’i
  (ega 2026-12-08; Ref `req_id` emas): `request.fragment.ref` (yozilgan ko‘rinishi, zanjirda qidirish uchun) va `request.fragment.refKey`
  (kichik harfga normallangan, SA L-2) — unikallik `refKey` bo‘yicha (advisory lock `ggpin:fragment-ref:<refKey>` + boshqa buyurtma urinishi →
  HELD `DUPLICATE_PAYLOAD`, indekssiz). Mavjud JSON maydon, sxema o‘zgarmagan.
  Indeks — ikkala tekshiruv ortidagi DB to‘sig‘i.
  Holat filtrisiz so‘rov qisman indeksni ishlata olmaydi — launch’da jadval kichik; oddiy `TonTransfer(payloadHash) WHERE purpose='ORDER'`
  indeksi — keyingi sxema o‘zgarishi, egadan so‘raladi.
- Mavjud qatorlar ham indekslanadi; production’da hali ORDER transferi yo‘q. Test fixture’lari har transferga o‘z payload’ini beradi.
- Raqamlash: p10 branch’i bilan merge’da (sanaga qarab) qayta raqamlanishi mumkin.
- Isbot: `packages/db/test/ton-transfer-payload-unique.e2e.test.ts` (indeks ta’rifi; har jonli holatda ikkinchi buyurtma `P2002`; to‘g‘ridan-to‘g‘ri
  `INSERT` xatosida indeks nomi; EXPIRED/ONCHAIN_FAILED dan keyin o‘tadi; o‘sha buyurtmaning EXPIRED dan keyingi urinishi; SELFTEST takrori),
  worker `fulfill-duplicate-payload.e2e-spec.ts` (kod tekshiruvi o‘chirilgan mutantni ham indeks ushlaydi).

## 5-faza S9: `FulfillmentAttempt.response.ton` kalitlari va yangi AuditLog action'lari

Sxema, migratsiya, enum va indeks **o‘zgarmaydi** (D-64 (1)): S9 faqat mavjud `FulfillmentAttempt.response` (`Json`) ichidagi `ton` obyektiga kalit qo‘shadi va mavjud `AuditLog` jadvaliga yangi `action` yozadi.

### `AuditLog`: S9 action'lari

Yuqoridagi CLI jadvalini to‘ldiradi (`actorType` — matn, DDL yo‘q). Hammasi `after` da operator (OS login — `after.osUser`) va majburiy `reason` bilan. S9 `audit-effects` qadami shu jadvaldagi action'larni o‘qiydi (har birini **o‘z** `targetType` i bilan; boshqa juftlik hech narsa rejalashtirmaydi — `AUDIT_EFFECTS_TARGETS`):

| `action`               | `targetType`         | Kim                                                                  | Izoh                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | -------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORDER_REVIEW_RESOLVE` | `Order`              | CLI, `ADMIN` yoki `SYSTEM` (reconciler)                              | NEEDS_REVIEW dan yagona chiqish (migratsiya 10 `Order_review_audit_check`); reconciler yozganida `actorType = 'SYSTEM'`, `adminAction` alerti yo‘q                                                                                                                                                                                                                                                  |
| `ORDER_RETRY`          | `Order`              | CLI                                                                  | buyurtmani qo‘lda qayta ishga tushirish (`order:retry`); urinishlar chegarasi shu qatordan keyingi urinishlarni sanaydi                                                                                                                                                                                                                                                                             |
| `FX_SET`               | `FxRate`             | CLI yoki `ADMIN` (`POST /admin/fx`)                                  | Kursni qo‘lda belgilash                                                                                                                                                                                                                                                                                                                                                                             |
| `FX_JUMP_LIMIT`        | `FxJumpLimit`        | `ADMIN` (OWNER, `POST /admin/fx/jump-limit`)                         | Jonli TON kursining 24 soatlik sakrash chegarasi. `targetId` = shu audit qatorining id’si (sozlama qatorining id’si ham shu), `before = {maxJumpBps}`, `after = {maxJumpBps, previousBps, adminRole, sessionId, otpVerified}`. DB trigger’i (`FxJumpLimit_stamp`) shu audit qatorisiz (id, action, `after.maxJumpBps` teng) sozlama qatorini qabul qilmaydi. `audit-effects` alertni qayta yuboradi |
| `SUPPLIER_KEY_SET`     | `SupplierCredential` | `ADMIN` (OWNER, `POST /admin/suppliers/:supplier/keys`)              | Ta’minotchi API kaliti qo‘shildi yoki almashtirildi (D-120). `targetId` = audit id = zanjir qatori id’si; `after = {supplier, sealDigest, kid, sealId, replacesId, adminRole, sessionId, otpVerified}` — konvert hech qachon. DB trigger’i (`SupplierCredential_guard`) shu audit qatorisiz qatorni qabul qilmaydi                                                                                  |
| `SUPPLIER_KEY_REVOKE`  | `SupplierCredential` | `ADMIN` (OWNER, `POST /admin/suppliers/:supplier/keys/:id/revoke`)   | Ta’minotchi API kaliti o‘chirildi (D-120). `after = {supplier, revokedId, adminRole, sessionId, otpVerified}`; `revokedId` = qatorning `prevId`                                                                                                                                                                                                                                                     |
| `TON_TX_HINT`          | `TonTransfer`        | CLI (faqat ega kanali: `after.actor = {type: 'CLI', role: 'OWNER'}`) | Z6: `CONSUMED_UNMATCHED` transferning tranzaksiyasi haqida eganing ko‘rsatmasi. `targetId` = transfer id, `after = {txHash (64 kichik hex), lt (o‘nlik matn), operator, …}`, `before = {status, seqno}`. Hint hech narsani isbotlamaydi: worker uni zanjirda tekshiradi (docs/06 «5-faza S9», Z6). Worker faqat eganing CLI qatorini hisobga oladi                                                  |

Hint'ning natijasi AuditLog'ga qaytib **yozilmaydi** (jadval append-only): u transferning urinishida, `response.ton.hint` da turadi (pastda).

**K8: `TON_WALLET_ROTATED`** (`targetType TonWallet`, `targetId` = yangi hamyon raw, `actorType CLI`, faqat ega kanali, OTP bilan; `ton:wallet-rotated`). `after = {newWalletAddress, closedAuditIds: [SENT_ELSEWHERE hodisa qatorlari id'lari], operator, osUser, otpVerified: true, actor}`, `before = {open: [{auditId, orderId, transferId, walletAddress}]}`. Worker imzodan oldin shu qatorlarni o‘qiydi: `closedAuditIds` da yo‘q `TON_UNMATCHED_RESOLVED`/`SENT_ELSEWHERE` hodisasi bo‘lsa yoki hodisa transferini hozirgi hamyon imzolagan bo‘lsa — hech narsa imzolanmaydi (docs/06 K8). `audit-effects` uni o‘qimaydi (`adminAction` ni API commit'dan keyin o‘zi qo‘yadi). Migratsiya yo‘q.

### `FulfillmentAttempt.response.ton` kalitlari

`response` — erkin JSON; TON moduli faqat `ton` obyektiga yozadi va `withTonFacts` bilan **qo‘shadi** (avvalgi kalitlar saqlanadi: keyingi timeout yozilgan bounce'ni o‘chirmaydi). Pul qiymatlari JSON'da **matn** (nanoton; `BigInt` JSON'da yo‘q), `lt` — o‘nlik matn, hash — 64 kichik hex. Kech faktlar (`late*`, `onchainFailed`) bir marta yoziladi (`addFactOnce`): bor kalit qayta yozilmaydi.

| Kalit                          | Shakl                                                                                                                                                                                                      | Kim yozadi (kod)                                          | Nima uchun / kim o‘qiydi                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `txHash`, `txLt`, `feeNanoTon` | bizning tranzaksiya (CONFIRMED dalili)                                                                                                                                                                     | `ton-outcome-writes.ts` (`deliver`)                       | Isbot `TON_TX` ni bog‘lash                                                                                                                                                                                                                                                                                                                                                                                          |
| `expiry`                       | `{first, second}`; kuzatuv = `{transferId, extMsgHash, validUntilMs, chainTime, atMs, seqno, lastTxLt}`                                                                                                    | `ton-outcome-writes.ts` (`expiry`)                        | EXPIRED ning ikki kuzatuvi (D-60 (2)); `TON_NOT_SENT` isboti va reconciler shularni o‘qiydi. `first` transfer keyin CONFIRMED bo‘lsa ham qoladi (dalil)                                                                                                                                                                                                                                                             |
| `suspect`                      | `{detail, txHash, txLt, feeNanoTon}`                                                                                                                                                                       | `ton-outcome-writes.ts`                                   | Tranzaksiya topildi, lekin imzolanganidek to‘lamagan; `NO_OUT_MESSAGE`/`ACTION_FAILED` bo‘lsa ONCHAIN_FAILED nomzodi                                                                                                                                                                                                                                                                                                |
| `witnessConflict`              | `{detail, witness}`                                                                                                                                                                                        | `ton-outcome-writes.ts`                                   | Guvoh bilan nizo: shu transfer hech qachon EXPIRED bo‘lmaydi; reconciler isbot qurmaydi                                                                                                                                                                                                                                                                                                                             |
| `bounce`                       | `{txHash, txLt, feeNanoTon, returnTxHash, returnLt, returnedNanoTon, destinationTxHash}`                                                                                                                   | `ton-outcome-writes.ts`, kech bounce `ton-late-bounce.ts` | Eganing `TON_BOUNCED` isboti shu faktlarni o‘qiydi                                                                                                                                                                                                                                                                                                                                                                  |
| `consumedUnmatched`            | `{walletSeqno}`                                                                                                                                                                                            | `ton-outcome-writes.ts`                                   | Seqno bizga nomaʼlum xabar bilan o‘tgan                                                                                                                                                                                                                                                                                                                                                                             |
| `timeout`                      | `true`                                                                                                                                                                                                     | `ton-outcome-writes.ts`                                   | `CONFIRM_TIMEOUT` sababi                                                                                                                                                                                                                                                                                                                                                                                            |
| `scan`                         | `{transferId, extMsgHash, covered: {lt, hash} \| null, pass: {anchor: {state, atMs}, next: {lt, hash}} \| null}` (qat’iy `strictObject`)                                                                   | `ton-scan-cursor.repository.ts`, `ton-scan-cursor.ts`     | Hal bo‘lmagan transferning skan kursori (L-2, Q-14): restart'dan keyin davom. **Maslahat (advisory)**: zanjirga zid bo‘lsa tashlanadi; `transferId` va `extMsgHash` ga bog‘langan, faqat transfer hal bo‘lmaguncha yoziladi (docs/06 «Skan kursori»)                                                                                                                                                                |
| `late`                         | `{from: 'EXPIRED' \| 'CONSUMED_UNMATCHED', outcome: 'CONFIRMED' \| 'SUSPECT' \| 'SEQNO_HELD' \| 'OTHER_TRANSFER', via: 'SCAN' \| 'HINT', detail?, auditId?, hintedTransferId?, txHash, txLt, feeNanoTon?}` | `ton-late-writes.ts`, `ton-late-other.ts`                 | «Yuborilmagan» deb hisoblangan transfer zanjirda topildi (72 soatlik kuzatuv yoki hint). `hasLateTonFact`: bor bo‘lsa transfer holati qanday bo‘lishidan qat’i nazar «isbotlangan yuborilmagan» emas — refund, hold, bekor qilish va yangi imzolash darvozalari to‘xtaydi; reconciler isbot sifatida olmaydi; faqat ega hal qiladi                                                                                  |
| `lateBounce`                   | `{txHash, txLt, feeNanoTon, returnTxHash, returnLt, returnedNanoTon, destinationTxHash, detail?: 'RETURN_ABOVE_SENT' \| 'RETURN_BELOW_FLOOR', orderStatus}`                                                | `ton-late-bounce.ts`                                      | `CONFIRMED` transferning manzili keyin xabarni qaytardi, lekin transfer `BOUNCED` bo‘la olmaydi (buyurtma `DELIVERED` va hokazo, yoki summa `TON_BOUNCED` diapazonidan tashqari). Reconciler SUSPECT deb hisoblaydi                                                                                                                                                                                                 |
| `lateDestination`              | `{verdict: 'DESTINATION_ABORTED' \| 'NOT_PAID', destTxHash: string \| null, orderStatus}`                                                                                                                  | `ton-late-writes.ts`                                      | Manzil xabarni bounce'siz abort qildi yoki unda yozilgan tx to‘lamagan. `late` bilan birga `hasLateTonFact` kalitlaridan biri (`TON_LATE_FACT_KEYS`)                                                                                                                                                                                                                                                                |
| `onchainFailed`                | `{txHash, txLt, outMsgCount: 0, sources}` (`sources` = 1 + guvohlar soni)                                                                                                                                  | `ton-late-writes.ts` (`failOnChain`)                      | `ONCHAIN_FAILED` ga o‘tkazishda tx hech narsa yubormagani primary va har guvohda tasdiqlangan; chiqish — eganing `TON_NOT_DEBITED` isboti                                                                                                                                                                                                                                                                           |
| `hint`                         | `{auditId, verdict: 'ACCEPTED' \| 'REJECTED', code?, message?}`; `message` = `OTHER_TRANSFER(<transferId>)`                                                                                                | `ton-late-writes.ts`                                      | Z6 hint'ning (`AuditLog.id` = `auditId`) worker hukmi; `code` — rad kodi (`TX_NOT_FOUND`, `FOREIGN_MESSAGE`, `OTHER_TRANSFER`, `SEQNO_MISMATCH`, `PAYEE_NOT_ALLOWED`, `AMOUNT_MISMATCH`, `PAYLOAD_MISMATCH`, `WITNESS_MISMATCH`, `DESTINATION_BOUNCED`…: `ton-tx-hint.verifier.ts`; `NO_WITNESS` hukm sifatida saqlanmaydi — guvoh ulangach o‘sha hint o‘ta oladi). `order:show` va hint takrorini aniqlash o‘qiydi |

Sodda qoidalar: `late` va `lateDestination` `hasLateTonFact` (`packages/db/src/orders/payout-state.ts`) uchun «kech zanjir fakti»; `lateBounce` va `bounce` esa alohida o‘qiladi (reconciler va `order:show`). Hint holati va `late` (`OTHER_TRANSFER`) boshqa transferning urinishida bo‘lishi mumkin: hint beriladigan transfer (T) va xabari topilgan transfer (T1) bitta buyurtmaniki.

## Migratsiya 13: 9-faza S10a — admin indekslari, `AdminSession.userAgent`, `AuditLog_actor_check` (D-78 (2))

`20261129100000_p9_admin_indexes` — `schema.prisma` + xom SQL, **qo‘shimcha**: bitta nullable ustun, yettita indeks va bitta `CHECK`;
qator o‘zgarmaydi, mavjud funksiya yoki trigger qayta yozilmaydi. Prisma faylni bitta tranzaksiyada bajaradi: qulflar COMMIT’gacha ushlanadi, shuning uchun boshida
`SET lock_timeout = '5s'` va jadvallar ilova tartibida olinadi: `Payment` → `Order` → `LedgerEntry` → `AuditLog` → `User`, oxirida `AdminSession`.

| O‘zgarish                                                                                | Nima uchun                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AdminSession.userAgent String?`                                                         | Ega sessiyalar ro‘yxati (`GET /admin/admins/:id/sessions`, docs/04). Login paytida User-Agent’dan C0/C1 boshqaruv belgilari olib tashlanadi va `truncateUserAgent(…, 512)` bilan kesiladi (`storedAdminUserAgent`); bo‘sh qolsa → `NULL`; migratsiyadan oldingi sessiyalar `NULL`                    |
| `Order (status, deliveredAt)`, `Payment (status, confirmedAt)`                           | Dashboard: davr bo‘yicha yetkazilgan buyurtmalar va tasdiqlangan to‘ldirishlar                                                                                                                                                                                                                       |
| `LedgerEntry (kind, createdAt)`                                                          | Qo‘lda pul kunlik cheki va admin yig‘indilari `kind` bo‘yicha                                                                                                                                                                                                                                        |
| `AuditLog (action, createdAt)`                                                           | Audit filtri `action` bo‘yicha, `ORDER_REFUND` qidiruvi                                                                                                                                                                                                                                              |
| `User (createdAt)`, `User (lastSeenAt)`                                                  | Admin foydalanuvchilar ro‘yxati filtrlari                                                                                                                                                                                                                                                            |
| `User_username_lower_idx` — `lower("username")` (faqat xom SQL; `schema.prisma` da izoh) | Admin `@username` qidiruvi: `lower("username") = lower($1)` (xom, parametrli; `AdminUsersReadRepository.idsByUsername`). `ILIKE` emas: u indeksni ishlatmaydi va `_`/`%` ni wildcard deb o‘qiydi                                                                                                     |
| `AuditLog_actor_check` (faqat xom SQL)                                                   | `actorType ∈ {ADMIN, SYSTEM, CLI}`; ikki tomonlama: `ADMIN` ⇔ `actorId IS NOT NULL` (SYSTEM/CLI qatorida `actorId` bo‘lmaydi, CLI operatori `after.operator` da); `actorId` bo‘sh satr emas. `NOT VALID` + `VALIDATE`: eski qatorlar bir marta tekshiriladi, buzuq eski qator bo‘lsa deploy yiqiladi |

- Isbot: `packages/db/test/check-constraints-audit-actor.e2e.test.ts` (CHECK qabul/rad, `VALIDATE` buzuq eski qatorni rad etadi,
  indekslar `pg_indexes` da, ustun turi), `apps/api/src/modules/admin/__tests__/admin-session-user-agent.e2e-spec.ts` (512 ga kesish, bo‘sh → `null`).

## Migratsiya 14 (p9): `AdminSession` qo‘riqchilari (xavfsizlik auditi F-1, ega 2026-11-30)

`20261130180000_p9_admin_session_guard` — faqat xom SQL (`schema.prisma` da izoh), **qo‘shimcha**: bitta `CHECK`, bitta funksiya va bitta
trigger; qator o‘zgarmaydi. P11-S6 dan beri `ggpin_api` `AdminSession` ga yoza oladi (INSERT, UPDATE faqat `lastUsedAt`/`revokedAt`/`updatedAt`);
qo‘riqchilar buzilgan api jarayoni bu huquq bilan «tugamaydigan» sessiya yasay olmasligi uchun. `SET lock_timeout = '5s'`; `NOT VALID` + `VALIDATE`.

| O‘zgarish                                      | Qoida                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AdminSession_lifetime_check` (CHECK)          | `expiresAt <= createdAt + 8 soat` (`ADMIN_SESSION_TTL_SEC` = 28 800 — env emas, konstanta) va `createdAt <= lastUsedAt <= expiresAt` (F-1b). CHECK ichida `now()` yo‘q, «`createdAt` ≈ `now()`» tekshiruvi ataylab yo‘q: `createdAt` ni ilova soati yozadi (testlarda soxta soat)                                                                                                                                                                                                       |
| `AdminSession_guard` (BEFORE INSERT OR UPDATE) | Yangi sessiya bekor qilingan holda tug‘ilmaydi va `createdAt` DB soatidan (`timezone('UTC', clock_timestamp())`) 10 daqiqadan ko‘p oldinda bo‘lmaydi (F-1a / M-1: kelajak sanali «ekilgan» login); `revokedAt` faqat `NULL` → qiymat, bir marta; `lastUsedAt` faqat oldinga; bekor qilingan sessiyada `revokedAt` va `lastUsedAt` muzlaydi (faqat `updatedAt` o‘zgarishi mumkin); `id`, `adminId`, `tokenHash`, `expiresAt`, `ip`, `userAgent`, `createdAt` o‘zgarmas. SQLSTATE `GG001` |

- Xabarlar faqat jadval va ustun nomlarini aytadi — qator `id` si ham yo‘q (CR #6).
- Ilova: bitta qoida — `adminSessionWithinLife` / `adminSessionLifeWhere` (`apps/api/src/common/admin/admin-session-life.ts`). U uch joyda
  ishlatiladi: `isSessionLive` (AdminGuard, + idle soati), `adminSessionOpen` (pul/akkaunt amali tranzaksiyasi ichidagi qayta tekshiruv) va
  `liveSessionWhere` (admin ro‘yxatidagi `activeSessions`). Sessiya o‘lik, agar bekor qilingan bo‘lsa, `expiresAt` yoki `createdAt + ADMIN_SESSION_TTL_SEC`
  o‘tgan bo‘lsa, yoki `createdAt`/`lastUsedAt` ilova soatidan `ADMIN_SESSION_CLOCK_SKEW_SEC` (300 s, `packages/shared/src/admin/admin-roles.ts`)
  dan ko‘p oldinda bo‘lsa (F-1a). Vaqt — ilovaning (injected) soati.
- **F-1 qanday yopiladi:** DB 8 soatdan uzun, bekor qilingandan keyin qayta tiriltirilgan yoki DB soatidan 10 daqiqadan ko‘p kelajakdagi
  sessiyani qabul qilmaydi. 10 daqiqa ichida «ekilgan» qatorni ilova hozircha o‘lik deb hisoblaydi va u faqat soat `createdAt` ga 5 daqiqa (skew)
  qolganda tiriladi: ekish 8 soatni ko‘pi bilan shu 10 daqiqaga cho‘zadi. `revokeAllOf` (`admin:deactivate`, panel revoke) bunday qatorni ham yopadi.
  Qoldiq: buzilgan api haqiqiy, 8 soatlik sessiyani ochishi mumkin (login qilish huquqi o‘zi shu) — buni DB to‘xtata olmaydi.
- Testlar: admin e2e harness (`admin-e2e.harness.ts`) har testdan keyin soxta soatni real vaqtga qaytaradi va soat 9 daqiqadan ko‘p oldinda bo‘lsa
  `login()` ni aniq xato bilan to‘xtatadi (DB oynasi 10 daqiqa); soatni soatlab suradigan testlar login’ni surishdan oldin qiladi.
- `deploy/postgres/verify-roles/02-functions-triggers.sql`: trigger ro‘yxatida `AdminSession|AdminSession_guard|ggpin_admin_session_guard`,
  trigger `tgtype` aniq qiymati, funksiya tanasining md5 i (`ggpin_payment_card_cap_check` kabi) va `AdminSession_lifetime_check` ning aniq
  `pg_get_constraintdef` satri + `convalidated = true`.
- Isbot (repoda qayta yurgiziladi): `packages/db/test/admin-session-guard.e2e.test.ts` (har rad etish GG001 yoki CHECK 23514; 10 daqiqadan
  oldinda `createdAt` GG001, oyna ichidagisi o‘tadi; `lastUsedAt > expiresAt`; ruxsat etilgan yo‘llar: login, touch, revoke),
  `packages/db/test/admin-session-guard-role.e2e.test.ts` (xuddi shu qo‘riqchilar api’ning `AdminSession` huquqlari bilan vaqtinchalik rol ostida,
  `SET LOCAL ROLE`, tranzaksiya oxirida rollback), `apps/api/src/common/admin/__tests__/admin-session-life.spec.ts` (2099 sanali qator uch joyda ham
  o‘lik), `apps/api/src/modules/admin/__tests__/admin-session.spec.ts` va `admin-session.e2e-spec.ts` (oynadagi kelajak qatori hozir 404 va
  sanalmaydi, skew chegarasida tiriladi, `admin:deactivate` uni ham yopadi). Haqiqiy `grants.sql` va `ggpin_api` bilan to‘liq rollar smoke’i repoda
  yo‘q: u p9 merge paytida qo‘lda yurgizilgan (2026-11-30 va 2026-12-02, natija PASS=113 FAIL=0, repoda saqlanmagan); deploy’da `verify-roles` katalogni
  tekshiradi.

## Migratsiya 15: backup’dan tiklashdan keyingi karantin (ega qarori 2026-12-04, launch’dan oldin)

`20261204100000_restore_quarantine` — faqat xom SQL, **qo‘shimcha**: ustun, jadval, indeks yoki qator o‘chirilmaydi va o‘zgarmaydi.
Muammo: PITR yoki dump restore bazani T nuqtaga qaytaradi; T dan keyin aslida yetkazilgan buyurtma yana PAID, QUEUED, HELD yoki PROCESSING
bo‘lib ko‘rinadi, uning T dan keyingi `FulfillmentAttempt` va `TonTransfer` qatorlari yo‘qolgan — worker uni ikkinchi marta to‘laydi. Ega CLI’si
`order:quarantine-after-restore` (docs/09) ularning hammasini bitta tranzaksiyada `NEEDS_REVIEW` ga o‘tkazadi; keyin har biri `order:resolve`
bilan dalil asosida hal qilinadi. `SET lock_timeout = '5s'`.

| O‘zgarish                                                                                            | Qoida                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ggpin_order_edge_allowed` (`CREATE OR REPLACE`)                                                     | Migratsiya 10 dagi tana so‘zma-so‘z + uchta qirra: PAID, QUEUED, HELD → NEEDS_REVIEW (PROCESSING → NEEDS_REVIEW avvaldan bor). Hamon `ORDER_TRANSITIONS` ning barcha aktorlar bo‘yicha birlashmasi (test har juftlikni solishtiradi). Uni chaqiradigan `ggpin_order_status_guard` ga (p10 `p10_promo_checks` uni qayta yozadi) tegilmaydi                                                                                                                                                                                                                                                                                                                                                                                       |
| `Order_status_reason_check` (qayta yaratildi)                                                        | Migratsiya 10 ro‘yxati + `RESTORE_QUARANTINE` (`ORDER_STATUS_REASONS` bilan teng, test solishtiradi). `NOT VALID` + `VALIDATE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `Order_quarantine_guard` (BEFORE UPDATE)                                                             | PAID / QUEUED / HELD → NEEDS_REVIEW faqat `statusReason = 'RESTORE_QUARANTINE'` bilan; bu sabab faqat PAID / QUEUED / HELD / PROCESSING → NEEDS_REVIEW o‘tishida qo‘yiladi va holat o‘zgarmaguncha o‘zgartirilmaydi ham, olib tashlanmaydi ham (review M1: sababni o‘chirib karantindan chiqib bo‘lmaydi). DELIVERED uni tozalaydi, FAILED va refund saqlaydi. GG001                                                                                                                                                                                                                                                                                                                                                            |
| `Order_quarantine_audit_check` (DEFERRED, COMMIT’da)                                                 | Shu o‘tish o‘sha tranzaksiyada `AuditLog(action = 'ORDER_RESTORE_QUARANTINE', targetType = 'Order', targetId = buyurtma)` talab qiladi: `actorType = 'CLI'`, `after.operator.role = 'OWNER'`, `after.otpVerified = true`, `after.from` = chiqib ketgan holat. GG001                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Order_quarantine_exit_check` (DEFERRED)                                                             | `ORDER_RESTORE_QUARANTINE` audit qatori bor buyurtma (review M1: sababga emas, qatorga bog‘langan) NEEDS_REVIEW dan faqat operator qarori bilan chiqadi: `ORDER_REVIEW_RESOLVE` qatorida `after.resolver = 'operator'`, yoki (faqat DELIVERED ga) eganing `ORDER_RESTORE_DELIVER` qatori. Reconciler’niki rad etiladi — u tiklangan zanjir qatorlarini o‘qiydi, T dan oldingi EXPIRED transfer T dan keyingi to‘lov haqida hech narsa demaydi. `resolveNeedsReview` ham sabab **yoki** audit qatori bo‘yicha reconciler’ni rad etadi. Refund (FAILED) uchun qator `proof.kind = MANUAL`, `otpVerified = true`, `operator.role = OWNER` va `acknowledgements` da `RESTORE_CHECKED` bo‘lishi shart (xavfsizlik auditi M-1). GG001 |
| `ggpin_restore_deliver_audit_ok` (yangi, STABLE)                                                     | `ORDER_RESTORE_DELIVER` qatori: `actorType = 'CLI'`, `after.operator.role = 'OWNER'`, `after.otpVerified = true`, berilsa `after.attemptId` = urinish. Uch tekshiruv shu bitta joydan foydalanadi                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ggpin_attempt_guard` (`CREATE OR REPLACE`)                                                          | Migratsiya 10 tanasi so‘zma-so‘z + bitta qoida: `adapter = 'RESTORE_EVIDENCE'` urinish faqat karantindagi buyurtma (NEEDS_REVIEW + `RESTORE_QUARANTINE`) uchun tug‘iladi (hamon SENDING); boshqa har urinish hamon faqat PROCESSING buyurtmaga; PROCESSING buyurtmaga RESTORE_EVIDENCE urinish bo‘lmaydi. p10 va boshqa tarmoqlar bu funksiyaga tegmaydi                                                                                                                                                                                                                                                                                                                                                                        |
| `ggpin_order_review_audit_check` (`CREATE OR REPLACE`)                                               | Migratsiya 10 tanasi + bitta chiqish: `OLD.statusReason = RESTORE_QUARANTINE` buyurtma NEEDS_REVIEW → DELIVERED ga `ORDER_REVIEW_RESOLVE` o‘rniga eganing `ORDER_RESTORE_DELIVER` qatori bilan chiqadi. p10 va boshqa tarmoqlar tegmaydi                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `FulfillmentAttempt_restore_evidence_check` (DEFERRED, AFTER INSERT, `adapter = 'RESTORE_EVIDENCE'`) | COMMIT’da urinish CONFIRMED, buyurtmasi DELIVERED va eganing `ORDER_RESTORE_DELIVER` qatori shu urinishni nomlaydi. Yarim yo‘lda to‘xtagan yoki eganing qatorisiz «yetkazish» commit bo‘lmaydi. Dalil kaliti `externalRef` da, `FulfillmentAttempt_adapter_externalRef_key` unique: bir dalil — bir buyurtma. GG001                                                                                                                                                                                                                                                                                                                                                                                                             |

- **Ilova (@repo/shared, @repo/db):** `ORDER_ACTORS` ga `restore_quarantine` qo‘shildi; uning qirralari faqat PAID / QUEUED / HELD / PROCESSING →
  NEEDS_REVIEW (PROCESSING → NEEDS_REVIEW `system` niki ham bo‘lib qoladi). `system` va `admin` yangi qirralarni ololmaydi. Yagona yozuvchi —
  `quarantineOrderAfterRestore` (`packages/db/src/orders/restore-quarantine.ts`): buyurtma qulfi ostida holatni CAS bilan o‘zgartiradi, `OrderEvent`
  (`actor = ADMIN:<operator>`, `note = restore quarantine (audit <id>)`) va `AuditLog` ni yozadi; boshqa holatdagi buyurtmaga tegmaydi (`null`,
  idempotent). `transitionOrder` `restore_quarantine` aktori va `RESTORE_QUARANTINE` sababini rad etadi (`RestrictedTransitionError`);
  `applyTransition` aktor va sababni faqat birga qabul qiladi. `resolveNeedsReview` karantindagi buyurtmani reconciler’ga bermaydi
  (`ReviewProofError ACTOR_MISMATCH`). Pul harakati yo‘q: ledger, attempt va transferga tegilmaydi.
- `AuditLog`: yangi action’lar `ORDER_RESTORE_QUARANTINE` va `ORDER_RESTORE_DELIVER` (pastda). Karantin: (`targetType = Order`, `actorType = CLI`, `actorId = null`, `before = {status, statusReason}`,
  `after = {status, statusReason, from, before (ISO | null), operator {type, id, role: OWNER}, osUser, otpVerified: true}`, `reason`, `ip`).
  S9 `audit-effects` uni o‘qimaydi (effekt yo‘q: mijozga xabar va alert ketmaydi).
- **p10 bilan merge:** `feat/p10-promo` `ggpin_order_status_guard` ni qayta yozadi, `ggpin_order_edge_allowed` ga tegmaydi — ikkalasi bir-birini
  yo‘qotmaydi. Matn ziddiyati faqat `packages/db/test/order-status-guard.e2e.test.ts` (`moveOrder`) va verify-roles trigger ro‘yxatida bo‘ladi.
- `deploy/postgres/verify-roles/02-functions-triggers.sql`: trigger ro‘yxatiga to‘rtta yangi trigger qo‘shildi (uchta Order, bitta FulfillmentAttempt).
- **Rollar (review B1):** prod’da ops CLI `ggpin_api` rolida ishlaydi. `deploy/postgres/grants.sql`: `ggpin_api` ga `FulfillmentAttempt` INSERT, jadvalda RLS:
  `attempt_insert_api` — faqat `adapter = 'RESTORE_EVIDENCE'`, `attempt_insert_fulfillment` — shu adapterdan boshqasi, `attempt_select` va
  `attempt_update` — ikkala rol uchun `true`. `verify-roles/03-privileges.sql` (`FulfillmentAttempt|SIU|SIU|-`) va `04-rls.sql` (to‘rt policy, RLS jadvali)
  yangilandi. Karantin va restore yetkazishi `ggpin_api` huquqlari bilan ishlaydi; `ggpin_fulfillment` ikkala audit qatorini yoza olmaydi (AuditLog RLS),
  shuning uchun karantin qirralarini ham, restore yetkazishini ham ololmaydi (`packages/db/test/restore-roles.e2e.test.ts`, `SET LOCAL ROLE`).
  **p10 merge’da (2026-12-06):** restore yetkazishi transition core orqali mukofotlarni yozadi (`OrderReward`, `CoinEntry`, `REFERRAL_BONUS`),
  shuning uchun `ggpin_api` ga `OrderReward` va `CoinEntry` uchun SELECT/INSERT grant’i berildi; `CoinEntry` da `coin_insert_api` policy’si
  fulfillment’nikidek: faqat EARN/ORDER, `EXISTS OrderReward`, buyurtma DELIVERED, tangalar qarorga teng (SA L-2); `REFERRAL_BONUS` ni
  `ledger_insert_api` qabul qiladi. Isbot: `packages/db/test/reward-roles.e2e.test.ts`, `verify-roles/04-rls.sql`.
- **Xabarlar (review M3, ega qarori 2026-12-04):** karantindagi buyurtma (`isRestoreQuarantined`: NEEDS_REVIEW + `RESTORE_QUARANTINE`) uchun
  mijozga ORDER_REVIEW / ORDER_ACCEPTED xabari va egaga `needsReview` alerti yuborilmaydi: API’ning `OrderNotifyRenderer` va `NotifyConsumer`
  (`FulfillmentAlertRenderer.silenced`) ularni yubormasdan yopadi — qaysi producer qo‘ygan bo‘lsa ham (worker notice-resend, sweep, fulfill replay).
  Yechimdan keyingi (DELIVERED, refund) mijoz xabari va `reviewResolved` alerti odatdagidek ketadi; restore yetkazishi xabar yubormaydi.
- **Karantin refund’i (xavfsizlik auditi M-1, ega 2026-12-04):** restore T dan keyingi, aslida to‘lagan urinishni (masalan, 1-urinish EXPIRED,
  2-urinish T dan keyin to‘lagan) o‘chirgan bo‘lishi mumkin; qolgan qatorlarga qaraydigan `TON_NOT_SENT` shunda «to‘lanmagan» deb refund qilardi.
  Shuning uchun karantin audit qatori bor buyurtma FAILED ga faqat MANUAL dalil, OWNER + OTP va `RESTORE_CHECKED` bayonoti bilan o‘tadi
  («T dan keyingi hot wallet chiquvchi tx’lari va Fragment tarixi tekshirildi»): `review-quarantine-rule.ts` (`QUARANTINE_NEEDS_MANUAL`,
  `RESTORE_CHECK_REQUIRED`, `OWNER_REQUIRED`), `REVIEW_ACKNOWLEDGEMENTS` ga `RESTORE_CHECKED` qo‘shildi, CLI `order:resolve --restore-checked`
  (OTP flag’i `restore-checked`), DB — `Order_quarantine_exit_check`. DELIVERED chiqishlari o‘zgarmagan.
- **Worker to‘xtatilgan bo‘lishi shart (xavfsizlik auditi M-2):** `order:quarantine-after-restore` Redis’dagi `worker:heartbeat` bor bo‘lsa
  `WORKER_RUNNING`, o‘qib bo‘lmasa `WORKER_STATE_UNKNOWN` bilan rad etadi (fail-closed, override yo‘q; `worker-liveness.ts`). Reconciler’ning
  `reviewPage` i karantin buyurtmalarini olmaydi (`statusReason` NULL yoki `RESTORE_QUARANTINE` emas; review L-1).
- **Dalil kaliti (L-2):** TON hash `TonTransfer.txHash` bilan ham, `extMsgHash` bilan ham solishtiriladi; Fragment havolasi trim + kichik harf
  (formati harfga sezgirmi noma’lum: faqat registr bilan farq qiladigan ikki havola bitta deb hisoblanadi — xavfsiz tomoni).
- **Qoldiq xavf (L-3):** (1) restore yetkazishi va karantin refund’i eganing dalili va bayonotiga tayanadi: API TON zanjirini o‘zi tekshirmaydi
  (TON klienti faqat worker’da) — noto‘g‘ri tekshiruv pulni yo‘qotadi, iz AuditLog’da qoladi; (2) Fragment havolasi formati aniq emas;
  (3) heartbeat tekshiruvi `WORKER_ROLE=fulfillment` kalitiga tayanadi: qo‘lda, heartbeat’siz ishga tushirilgan to‘lovchi jarayonni sezmaydi;
  (4) audit qatorlari iz, chegara emas: `ggpin_api` roli (CLI va HTTP API bitta rol) qatorni soxtalashtira oladi — worker rollari esa yo‘q (RLS);
  (5) T dan keyingi to‘ldirishlar, bonuslar va boshqa yozuvlar ham restore bilan yo‘qoladi — bu karantin faqat buyurtmalarni qamraydi.
- **Hajm (review M2):** karantin tranzaksiyasi limiti `15 s + 60 ms × buyurtmalar soni`, `maxWait` 10 s; har so‘rov API’ning `statement_timeout`
  (20 s) va `idle_in_transaction_session_timeout` (30 s) ichida. 500 buyurtma e2e’da o‘lchandi (hisobotda).
- Isbot: `packages/shared/src/order-state.test.ts`, `packages/db/test/restore-quarantine.e2e.test.ts`, `restore-quarantine-exit.e2e.test.ts`,
  `order-status-guard.e2e.test.ts` (juftliklar va sabab ro‘yxati), `apps/api/src/modules/orders/admin/__tests__/order-quarantine.service.spec.ts`,
  `apps/api/src/cli/__tests__/ops-cli-order-quarantine.e2e-spec.ts`; restore yetkazishi: `packages/shared/src/orders/restore-evidence.test.ts`,
  `packages/db/test/restore-deliver.e2e.test.ts`, `order-restore-deliver.service.spec.ts`, `ops-cli-order-restore-deliver.e2e-spec.ts`.
- **Restore yetkazishi (ega qarori 2026-12-04, ikkinchi qism):** T dan keyin aslida yetkazilgan, karantindagi buyurtma `order:resolve --delivered`
  bilan yopilmaydi (urinish qatori yo‘qolgan: `MISMATCH`). Uning yo‘li — `deliverQuarantinedOrder` (`packages/db/src/orders/restore-deliver.ts`,
  CLI `order:deliver-after-restore`, docs/09): buyurtma qulfi ostida, NEEDS_REVIEW + `RESTORE_QUARANTINE`, uchib ketayotgan urinish yo‘q, har transfer
  EXPIRED yoki ONCHAIN_FAILED; dalil (`TON_TX` — 64 kichik hex, yoki `FRAGMENT` — Fragment havolasi; `packages/shared/src/orders/restore-evidence.ts`)
  boshqa joyda bizniki emas (`TonTransfer.txHash`, `TON_TX_HINT`, `ORDER_REVIEW_RESOLVE` proof’idagi `txHash`). Bitta tranzaksiyada:
  `FulfillmentAttempt(adapter = RESTORE_EVIDENCE, externalRef = ton:<hex> | fragment:<ref>, request = {restore, evidence})` SENDING → CONFIRMED,
  `AuditLog(ORDER_RESTORE_DELIVER)` (`before = {status, statusReason}`, `after = {status, attemptId, evidence {…, key}, operator {type, id, role: OWNER},
osUser, otpVerified: true}`), so‘ng transition core orqali NEEDS_REVIEW → DELIVERED (`OrderEvent actor = ADMIN:<operator>`,
  `note = restore delivery (audit <id>)`, `deliveredAt` DB soati). **TonTransfer yasalmaydi:** imzolangan xabar ustunlari (seqno, BOC, hash…) noma’lum;
  transfersiz urinishni DELIVERED qoidasi qabul qiladi. Xaridorning puli harakatlanmaydi va unga «yetkazildi» xabari ketmaydi; yetkazish
  mukofotlari (referal bonusi, cashback EARN) va `REFERRAL_BONUS` xabari esa beriladi (pastda «Bonuslar»); `audit-effects` bu action’ni o‘qimaydi. Xatolar: `RestoreDeliverError`
  (`NOT_QUARANTINED`, `LIVE_PAYOUT`, `EVIDENCE_USED`, `INVALID_EVIDENCE`). Xuddi shu dalil bilan qayta yurish — `applied: false`.
- **Bonuslar (referral, cashback; p10 merge 2026-12-06):** restore yetkazishi ham transition core’dagi yagona hook’dan o‘tadi (D-79;
  `grantDeliveryRewards`, `OrderReward.orderId` unique, `REFERRAL/<orderId>` ledger va `ORDER/<orderId>` CoinEntry kalitlari): o‘sha
  tranzaksiyada `OrderReward`, inviter’ga `LedgerEntry(REFERRAL_BONUS)` va xaridorga `CoinEntry(EARN)` yoziladi. Restore oldingi mukofotni
  yetkazish bilan birga o‘chirgan, shuning uchun bitta yangi qaror — ikki marta emas va yo‘qolmaydi. p10 guard’i (`Order_delivered_reward_check`)
  DELIVERED’ni OrderReward’siz qabul qilmaydi. Commit’dan keyin api `OrderRewardEffects.afterDelivered`: inviter’ning `wallet:` va xaridorning
  `coins:` keshi o‘chiriladi, `REFERRAL_BONUS` xabari `referral-<orderId>` id bilan navbatga qo‘yiladi. Xuddi shu dalil bilan qayta yurish
  (`applied: false`) hech narsa yozmaydi, lekin effektlarni qaytaradi: id’lar barqaror, dublikat bo‘lmaydi, yo‘qolgan effekt tiklanadi (CR #5).
  Isbot: `packages/db/test/restore-rewards.e2e.test.ts`, `order-restore-deliver.service.spec.ts`, `ops-cli-order-restore-deliver.e2e-spec.ts`.

## Migratsiya 16: 10-bosqich — promo (`20261127100000_p10_promo` + `20261127100100_p10_promo_checks`, S3: `20261130100000_p10_rewards_guard`)

> Raqam: 10-bosqich `main` ga 12–15 dan keyin qo‘shildi, shuning uchun bo‘lim 16; vaqt belgilariga ko‘ra toza bazada bu migratsiyalar 12 dan
> oldin (`p10_promo*`) va 13 bilan 14 orasida (`p10_rewards_guard`) qo‘llanadi. Ular 12–15 dagi funksiya va trigger’larni qayta yozmaydi
> (`ggpin_order_status_guard` ni faqat shu bo‘lim yozadi), shuning uchun ikkala tartibda (toza baza yoki 12–15 allaqachon qo‘llangan baza)
> natija bir xil.

> 10-bosqich S2 (D-72). Ikki migratsiya: birinchisi ustun, enum qiymati va jadvallarni qo‘shadi; ikkinchisi CHECK, trigger va
> guard funksiyalarini qo‘shadi (yangi enum qiymati uni qo‘shgan tranzaksiyada ishlatilmaydi). `BonusCode`, `DiscountTier` va
> `DiscountCode` ga standartsiz NOT NULL ustunlar qo‘shilgani uchun birinchi migratsiya avval bu jadvallar bo‘shligini tekshiradi va
> bo‘sh bo‘lmasa aniq GG002 xato bilan to‘xtaydi.
>
> **Rejadan og‘ish (Variant A, 2026-11-27):** `Order.status → DELIVERED` ⇒ `OrderReward` deferred guard’i S2 da yo‘q. U S3 da alohida
> migratsiya (`…_p10_rewards_guard`, faqat SQL) bo‘lib, yetkazish hook’i bilan birga keladi. S2 da `OrderReward` jadvali, unique,
> indekslar, qiymat CHECK’i va append-only trigger bor.

Faqat **qo‘shimcha** o‘zgarishlar: hech bir ustun o‘chirilmaydi va nomi o‘zgarmaydi; yangi trigger va deferred guard’lar faqat yangi
qatorlarga ta’sir qiladi.

| Joy                                        | O‘zgarish                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Sabab                                                                                |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `LedgerKind`                               | `BONUS_CODE` qiymati; belgi CHECK’ida musbat                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | D-72 (9): bonus kodning so‘mi `ADJUSTMENT` emas                                      |
| `LEDGER_REF_TYPES` (`@repo/db`)            | `BONUS` (bonus kod, `refId` = `BonusRedemption.id`), `DISCOUNT_CODE` (`CoinEntry(SPEND)`, `refId` = `DiscountCode.id`)                                                                                                                                                                                                                                                                                                                                                                                                                                                      | idempotentlik kaliti `(refType, refId, kind)`                                        |
| `Quote`                                    | `discountTiyin BigInt @default(0)`; CHECK `0 ≤ discountTiyin < priceTiyin`, kodsiz kotirovkada `0`; o‘zgarmaslik trigger’iga qo‘shiladi                                                                                                                                                                                                                                                                                                                                                                                                                                     | chegirma kotirovkada qulflanadi                                                      |
| `Order` INSERT guard (`CREATE OR REPLACE`) | `NEW.discountTiyin = quote.discountTiyin`; kodli kotirovkada `DiscountCode.userId = NEW.userId`; deferred: tranzaksiya oxirida `DiscountCode.usedOrderId = NEW.id`                                                                                                                                                                                                                                                                                                                                                                                                          | kod faqat egasiga va bir marta                                                       |
| `DiscountTier`                             | `maxDiscountTiyin BigInt` (NOT NULL, standartsiz; CHECK `> 0`: har tier’da chegara bor, 0 chegara tangani olib chegirma bermaydi), `validDays Int @default(30)` (CHECK `≥ 1`)                                                                                                                                                                                                                                                                                                                                                                                               | D-72 (5): kod chegarasi va muddati                                                   |
| `DiscountCode`                             | `maxDiscountTiyin BigInt` (NOT NULL, tier’dan nusxa, CHECK `> 0`). O‘chirilmaydi; `usedOrderId` faqat shu egasining shu kod kotirovkasidan qilingan `PAID` buyurtmasiga yoziladi. Guard: INSERT ⇒ shu tranzaksiyada `CoinEntry(SPEND, DISCOUNT_CODE/<id>) = −tier.priceCoins` va `bps = tier.bps`; `userId, tierId, bps, code, maxDiscountTiyin, expiresAt` o‘zgarmas; `usedOrderId` faqat `NULL → id`, istisno `id → NULL` faqat buyurtma `REFUNDED` va hech qachon `DELIVERED` bo‘lmagan bo‘lsa                                                                           | D-72 (8): avtomatik refund’da kod qaytadi                                            |
| **`OrderReward`** (yangi)                  | `orderId @unique`, `buyerId`, `referrerId?`, `referralBps`, `referralTiyin BigInt`, `cashbackBps`, `cashbackCoins BigInt`, `skipReason?` (`NO_REFERRER`, `REFERRER_BLOCKED`, `DAILY_CAP`, `RATE_ZERO`, `SETTINGS_INVALID`; S3 da `BUYER_BLOCKED`), `coinUnitTiyin BigInt` (S3), `createdAt`; append-only; `@@index([referrerId, createdAt])`, `@@index([buyerId])`, `@@index([createdAt, id])` (S3); CHECK: bps 0..300, summalar ≥ 0, `referrerId <> buyerId`, taklif qiluvchisiz `referralTiyin = 0`. DELIVERED ⇒ `OrderReward` deferred guard’i S3 da (yuqoridagi og‘ish) | D-72 (6): mukofot qarori izi; qaytarish berilgan summani qayta hisoblamaydi          |
| `User`                                     | `referredById` o‘zgarmas (faqat `NULL → id`); `marketingOptOut Boolean @default(false)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | inviter almashtirilmaydi; rassilkadan chiqish (D-72 (11))                            |
| `BonusCode`                                | `isActive Boolean @default(true)`, `hint String` (oxirgi 2 belgi), `label String` (ichki nom), `requiresPurchase Boolean @default(true)`                                                                                                                                                                                                                                                                                                                                                                                                                                    | D-72 (9)                                                                             |
| `BonusRedemption`                          | append-only trigger; deferred guard: redemption ⇒ mos `LedgerEntry(BONUS_CODE, BONUS/<id>)` yoki `CoinEntry(EARN, BONUS/<id>)`; teskari deferred guard: har `BONUS_CODE` yozuvi o‘z foydalanuvchisining so‘m kodli redemption mukofoti                                                                                                                                                                                                                                                                                                                                      | mukofotsiz yoki ikki mukofotli redemption yo‘q                                       |
| `Broadcast`                                | `buttonTextUz?`, `buttonTextRu?`, `buttonUrl?`, `cursorUserId?`, `blockedCount Int @default(0)`, `testSentAt?`, `startedAt?`, `finishedAt?`; CHECK `status IN (DRAFT, SENDING, DONE, CANCELLED)`                                                                                                                                                                                                                                                                                                                                                                            | D-72 (11): kursor bilan yuborish va hisobot                                          |
| `Setting` qatorlari                        | `REFERRAL_BPS` = 100, `CASHBACK_BPS` = 50, `COIN_UNIT_TIYIN` = `"10000"`, `REFERRAL_DAILY_CAP_TIYIN` = `"10000000"`                                                                                                                                                                                                                                                                                                                                                                                                                                                         | D-72 (3), (4); `PromoSettingsSchema` (`packages/shared/src/promo/promo-settings.ts`) |
| Seed                                       | 4 tier: 0,2% / 15, 0,5% / 35, 1% / 70, 1,5% / 90 tanga; chegara 2 000 / 5 000 / 10 000 / 15 000 so‘m; 30 kun                                                                                                                                                                                                                                                                                                                                                                                                                                                                | D-72 (5); `DISCOUNT_TIERS_DEFAULT`                                                   |

- Hamma pul `BigInt` tiyinda, tangalar butun son (`BigInt`). JSON’da (`Setting.value`) pul — string, bps — son.
- Yaxlitlash (`packages/shared/src/promo/reward-math.ts`): foydalanuvchiga beriladigan (referal bonus, keshbek, chegirma) — pastga;
  foydalanuvchidan qaytarib olinadigan (mukofot qaytarilishi) — yuqoriga, lekin berilgandan oshmaydi.
- `CoinEntry` jadvali va `CoinKind` (EARN, SPEND, EXPIRE, ADJUSTMENT, REVERSAL) allaqachon bor (migratsiya 2); `refType` lari: keshbek
  `ORDER/<orderId>`, qaytarish `ORDER/<orderId>` (to‘liq) yoki `ADMIN_ACTION/<AuditLog.id>` (qisman), chegirma kodi
  `DISCOUNT_CODE/<id>`, bonus kod `BONUS/<redemptionId>`.
- Isbot (S2): `packages/db/test/promo-guards.e2e.test.ts`, `promo-discount-code.e2e.test.ts`, `promo-bonus-settings.e2e.test.ts` — har
  CHECK va trigger uchun ijobiy va salbiy holat; `schema.test.ts` da `LedgerKind` ↔ shared `LEDGER_KINDS` va `LEDGER_REF_TYPES` moslik testlari.
- `deliveredAt` faqat DELIVERED ga o‘tishda yoziladi va keyin hech o‘zgarmaydi, REFUNDED orqali ham (`Order_status_guard`, migratsiya 10),
  shuning uchun kodni qaytarish sharti `deliveredAt IS NULL` = «hech qachon yetkazilmagan».

### Review raundi (CR/SA, 2026-11-27) — shu ikki migratsiyaga qo‘shilgan guard’lar

- **`Quote_discount_guard`** (BEFORE INSERT): kodli kotirovkada kod shu foydalanuvchiniki, ishlatilmagan, `expiresAt > clock_timestamp()`
  va `discountTiyin` = 1 .. `min(kodning maxDiscountTiyin, priceTiyin × bps / 10000 pastga)`. Kodsiz — `0` (`Quote_discount_check`).
  `Order` guard’idagi «kod buyurtma egasiniki» tekshiruvi endi ikkinchi chiziq.
- **bps chegarasi:** `DiscountTier_bps_range_check` va `DiscountCode_bps_range_check` — `bps BETWEEN 1 AND 500` (`PROMO_TOTAL_MAX_BPS`);
  eski CHECK’lar o‘zgarmagan. `validDays` 1..365. `DiscountCode.expiresAt` NOT NULL.
- **`BonusCode_guard`** (BEFORE UPDATE/DELETE): `id, codeHash, hint, rewardType, rewardTiyin, rewardCoins, createdById, createdAt`
  o‘zgarmas; `usedCount` kamaymaydi; DELETE yo‘q (o‘chirish o‘rniga `isActive=false`).
- **`BonusCode_used_count_check`** (deferred, INSERT va `usedCount` UPDATE): COMMIT’da `usedCount` = redemption’lar soni. Redemption guard’i
  ham shuni va kod faol, muddati o‘tmaganini tekshiradi. Bir kodni bir vaqtda ishlatish `usedCount` qatori lock’i bilan ketma-ket bo‘ladi.
- **`BonusCode_promo_check`:** `rewardTiyin ≤ 100 000 000` (1 mln so‘m), `rewardCoins ≤ 10 000`, `char_length(hint) = 2`,
  `label` 1..100 belgi va bo‘sh emas.
- **`CoinEntry_ref_type_check`:** EARN ∈ {ORDER, BONUS}, SPEND = DISCOUNT_CODE, REVERSAL ∈ {ORDER, ADMIN_ACTION}, ADJUSTMENT = ADMIN_ACTION;
  EXPIRE hozircha umuman rad etiladi. **CoinEntry teskari guard’lari** (deferred, raund 2 da ikki trigger’ga bo‘lingan): EARN/BONUS ⇒ o‘z foydalanuvchisining COINS redemption’i,
  `coins = rewardCoins`; SPEND ⇒ o‘z foydalanuvchisining kodi, tier narxida. EARN/ORDER S3 da tekshiriladi.
- **`User.referredById`** `NULL → id` faqat foydalanuvchida hali buyurtma bo‘lmasa.
- **Rassilka rasmi (D-106, migratsiya `20261212100000_broadcast_photo`, faqat qo‘shish):** `Broadcast.imageSha256 String?` (FK →
  `MediaAsset.sha256`, `ON DELETE RESTRICT`, indeks), `Broadcast.photoFileId String?` (Telegram `file_id`; CHECK: faqat rasm bor
  bo‘lsa, `[A-Za-z0-9_-]{1,256}`). `Broadcast_values_check`: matn 1..4096, hisoblagichlar ≥ 0, `DRAFT`/`CANCELLED` dan boshqasida
  `startedAt`, `DONE`/`CANCELLED` da `finishedAt`, tugma uch maydoni birga yoki hech biri. `Broadcast_one_sending` — bir vaqtda
  ko‘pi bilan bitta `SENDING` (partial unique indeks). `ggpin_api`: `SELECT, INSERT` va ustun darajasida `UPDATE`
  (`createdById`, `createdAt`, `id` o‘zgarmaydi; `DELETE` yo‘q).
- **`OrderReward_values_check`:** bps 0..300; `skipReason` faqat beshta qiymatdan biri (S3 da oltita, pastda). **`Broadcast_button_url_check`:** `NULL` yoki `https://`.
- Pre-check xatosi **GG002**. Seed tier’larni faqat `DiscountTier` bo‘sh bo‘lsa yozadi.
- `LedgerEntry` va `Quote` dagi yangi CHECK’lar `NOT VALID` + `VALIDATE` bilan qo‘shiladi.
- **Rejadan og‘ishlar:** mukofot chegaralari (D-72 da yo‘q); `label` 1..100; EXPIRE rad etiladi; `hint` ham o‘zgarmas; `usedCount` tekshiruvi
  INSERT’da ham; bitta migratsiya tranzaksiyasida `NOT VALID` + `VALIDATE` lock bo‘yicha yutuq bermaydi.
- Isbot: `promo-review-orders.e2e.test.ts` (bir kodga ikki parallel buyurtma, CANCELLED → REFUNDED kodni qaytaradi, inviter, URL, OrderReward),
  `promo-review-bonus.e2e.test.ts` (BonusCode guard, `usedCount`, chegaralar, CoinEntry).

### Review raundi 2 (CR ship, SA pass with notes) — shu ikki migratsiyaga qo‘shilganlar

- **CoinEntry teskari guard’i ikkiga bo‘lindi:** `CoinEntry_bonus_earn_check` (`WHEN kind = EARN AND refType = BONUS`) va
  `CoinEntry_spend_check` (`WHEN kind = SPEND`). Keshbek `EARN/ORDER` hech birini yoqmaydi, shuning uchun fulfillment roli (p11) promo
  jadvallarini o‘qishi shart emas (bitta funksiyadagi `IF` yetmaydi: Postgres so‘rovdagi har jadval huquqini tekshiradi).
- **`BonusRedemption_stamp`** (BEFORE INSERT): `createdAt := timezone('UTC', clock_timestamp())` — muddat chaqiruvchi bergan vaqt bilan emas, DB soati bilan
  tekshiriladi (boshqa promo vaqt tekshiruvlari kabi `clock_timestamp()`).
- **`DiscountCode` INSERT:** `expiresAt` DB soatidan keyin va `≤ now + tier.validDays + 1 daqiqa`.
- **`CoinEntry_reversal_sign_check`:** `REVERSAL < 0` (eski `CoinEntry_coins_sign_check` o‘zgarmagan; u REVERSAL’ni `≠ 0` deb qo‘yardi).
- **`requiresPurchase`:** redemption guard’i — bayroq yoqilgan kodni faqat yetkazilgan xaridi bor foydalanuvchi ishlatadi
  (D-72 (9) «≥ 1 yetkazilgan xarid»). Yetkazilgan xarid = `deliveredAt IS NOT NULL AND status <> 'REFUNDED'` (texnik qaror, review raundi 3):
  to‘liq qaytarilgan buyurtma xarid hisoblanmaydi; qisman refund’dan keyin buyurtma `DELIVERED` qoladi (p9 S10 Q1=B) va hisoblanadi.
- **`referredById` kech bog‘lash:** o‘zi kimnidir taklif qilgan foydalanuvchiga inviter yozilmaydi (sikl A → B → A yo‘q); inviter qatori
  `FOR SHARE` bilan qulflanadi, ikki kesishgan bog‘lash ketma-ket bajariladi. Isbot: `promo-review-round3.e2e.test.ts` (ikki ulanish, A → B ochiq turganda B → A kutadi va rad etiladi).
- **Qoldiq xavf:** `User` INSERT’ida `referredById` tekshirilmaydi (trigger faqat UPDATE’da). API inviter’ni yangi foydalanuvchiga
  sign-up tranzaksiyasida UPDATE bilan yozadi; INSERT orqali sikl faqat bevosita SQL bilan mumkin.
- **Statik test:** `packages/db/src/session-replication-role.test.ts` — `session_replication_role` faqat test papkalarida (SQL izohlaridan
  tashqari).
- Isbot: `promo-review-round2.e2e.test.ts`; bir kodga ikki buyurtma testida yutqazgan tomonning xatosi (`usedOrderId never moves`) tekshiriladi.

### 10-bosqich S3 — `…_p10_rewards_guard` (yetkazishda mukofot)

Mukofot (`OrderReward` qarori, inviter’ga `LedgerEntry(REFERRAL_BONUS, REFERRAL/<orderId>)`, xaridorga `CoinEntry(EARN, ORDER/<orderId>)`)
DELIVERED bilan **bitta tranzaksiyada** yoziladi: yagona ilgak — `applyTransition` (`to = DELIVERED`), `packages/db/src/rewards/`.
Yozish tartibi: avval hamma summa hisoblanadi, keyin `OrderReward`, undan keyin yozuvlar (CR #2: p11 RLS `EXISTS OrderReward` qattiq
bo‘la oladi). Migratsiya qo‘shimcha: to‘rt funksiya va to‘rt deferred constraint trigger, bitta ustun, bitta CHECK, bitta indeks,
`OrderReward_values_check` qayta yaratilgan (eski ro‘yxat yangisining qismi). Hamma guard GG001.

| Trigger (deferred, COMMIT’da)      | Qoida                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Order_delivered_reward_check`     | `→ DELIVERED` ⇒ buyurtmaning `OrderReward`i bor, `buyerId` = buyurtma egasi, `referrerId` (bo‘lsa) = xaridorning `referredById`, `referralTiyin ≤ ⌊to‘langan × referralBps / 10000⌋`, `cashbackCoins ≤ ⌊⌊to‘langan × cashbackBps / 10000⌋ / coinUnitTiyin⌋` (to‘langan = `priceTiyin − discountTiyin`); `referralTiyin > 0` ⇔ aynan shu summadagi bitta REFERRAL_BONUS, `cashbackCoins > 0` ⇔ aynan shu tangadagi bitta EARN/ORDER |
| `OrderReward_delivered_check`      | `OrderReward` faqat o‘z xaridorining buyurtmasi **shu tranzaksiyada** yetkazilganda: `deliveredAt = timezone('UTC', now())::timestamp(3)` (SA M-1). Avval yetkazilgan buyurtmaga keyin qaror, bonus yoki tanga qo‘shib bo‘lmaydi                                                                                                                                                                                                   |
| `LedgerEntry_referral_bonus_check` | har REFERRAL_BONUS — `REFERRAL/<orderId>`, `OrderReward` dagi inviter va aynan uning summasi; qo‘lda bonus yo‘q (tuzatish — `ADJUSTMENT` + audit)                                                                                                                                                                                                                                                                                  |
| `CoinEntry_cashback_check`         | har EARN/ORDER — `OrderReward` dagi xaridor va aynan uning tangasi (EARN/BONUS o‘z guard’ida, alohida WHEN)                                                                                                                                                                                                                                                                                                                        |

- **`OrderReward.coinUnitTiyin BigInt NOT NULL`** (CR #12, ega 2026-11-30), CHECK `OrderReward_coin_unit_check`: `BETWEEN 1000 AND 1000000`
  (SA N-1; `PromoSettingsSchema` dagi `COIN_UNIT_MIN_TIYIN`/`COIN_UNIT_MAX_TIYIN` ko‘zgusi — ikkalasi birga o‘zgaradi). Yetkazishda
  o‘qilgan `COIN_UNIT_TIYIN` snapshot’i; sozlamalar buzuq (`SETTINGS_INVALID`) bo‘lsa D-72 standarti (10 000, oraliq ichida) yoziladi —
  hech narsa konvertatsiya qilinmagan. Standartsiz NOT NULL: S3 gacha `OrderReward` qatori hech qayerda yo‘q (S3 birinchi yozuvchi).
- **`OrderReward_values_check`** qayta yaratildi: `skipReason` oltita qiymatdan biri (`BUYER_BLOCKED` qo‘shildi) va `BUYER_BLOCKED` ⇒
  `referralTiyin = 0`, `cashbackCoins = 0`; har qanday `skipReason` ⇒ `referralTiyin = 0` (har sabab taklif qiluvchi bonusini
  to‘xtatadi) va `SETTINGS_INVALID` ⇒ `cashbackCoins = 0` (SA I-2). **`BUYER_BLOCKED`** (ega 2026-11-30, SA L-4): yetkazish paytida xaridor `isBlocked` yoki
  `purchaseFrozen` — bonus ham, keshbek ham yo‘q, buyurtma baribir DELIVERED, alert yo‘q.
- **`OrderReward_createdAt_id_idx`** (`@@index([createdAt, id])`, fulfillment M-1): reconciler’ning mukofot qadami shu tartibda sahifalaydi.
- **Kunlik cheklov:** `pg_advisory_xact_lock('referral-cap:<referrerId>')` dan keyin bugungi yalpi REFERRAL_BONUS yig‘indisi; kun —
  DB soati (`now()`) bo‘yicha Toshkent kalendar kuni. Lock’dan oldin `transaction_isolation = 'read committed'` tekshiriladi, aks holda
  `RewardIsolationError` va butun yetkazish tranzaksiyasi qaytadi (p11 karta cheklovi GG006 kabi).
- **Sozlamalar** (`PromoSettingsSchema`): har stavka 0..300 bps, `referralBps + cashbackBps ≤ 500`, `COIN_UNIT_TIYIN` 1 000..1 000 000
  tiyin; buzilgan qiymat → hech narsa berilmaydi, `SETTINGS_INVALID` va egaga alert (kuniga bitta).
- Isbot: `rewards-guard.e2e.test.ts`, `rewards-guard-late.e2e.test.ts`, `delivery-rewards.e2e.test.ts`, `delivery-rewards-cap.e2e.test.ts`,
  `delivery-rewards-edges.e2e.test.ts`; worker: `reward-ton-failure.e2e-spec.ts` (invariant 4), `reward-step.e2e-spec.ts`.

## Migratsiya 17: katalog rasmlari (`20261211100000_media_asset`, D-105)

Faqat qo‘shimcha: bitta yangi jadval, mavjud qator yoki jadval o‘zgarmaydi.

- **`MediaAsset`** — admin panelda yuklangan katalog rasmi: `sha256` (baytlarning SHA-256 i, kichik hex, **unique** — bir fayl
  bitta qator, qayta yuklash hech narsa yozmaydi), `mime` (`image/png` | `image/jpeg` | `image/webp`; tur baytlarning magic
  bytes’idan aniqlanadi, SVG hech qachon), `bytes` (BYTEA), `sizeBytes`, `width`, `height`, `createdById` → `AdminUser`
  (Restrict, indeks), `createdAt` (API soatidan yoziladi: kunlik limit — UTC kuniga 200 ta / 200 MiB yangi rasm — shu ustun bo‘yicha,
  advisory lock ostida sanaladi). `updatedAt` yo‘q: faqat qo‘shiladi.
- **CHECK `MediaAsset_format_check`:** `mime` uchtadan biri; `sha256` — 64 ta kichik hex belgi; `sizeBytes` 1..1 048 576 va
  `octet_length(bytes)` ga teng; `width`, `height` 1..4096.
- **Huquqlar (`deploy/postgres/grants.sql`, `verify-roles/03-privileges.sql`):** `ggpin_api` — `SELECT, INSERT` (yuklash
  `ON CONFLICT DO NOTHING` bilan, ommaviy o‘qish); UPDATE/DELETE hech kimga yo‘q; worker rollariga hech narsa.
- `Product.imageUrl` o‘zgarmadi (matn): `/assets/…` yoki `/media/<sha256>.<png|jpg|webp>`; ikkinchisi yozilganda API rasm
  borligini (xesh va tur) tekshiradi (`MEDIA_NOT_FOUND`). Rasm baytlari Postgres’da, shuning uchun restic/WAL backup’ga
  avtomatik kiradi. Endpointlar — `docs/04` «Katalog» → «Rasmlar».

### `CostSnapshot.supplierSku` — narxlangan ta’minotchi kodi (migratsiya `20261215100000_cost_snapshot_supplier_sku`, D-108 (1), faqat qo‘shish)

- `supplierSku TEXT?` — narx so‘ralgan paytdagi `Sku.supplierSku`. `NULL` — kod bilan narxlanmagan qator: Fragment (Stars, Premium),
  mahsulot darajasidagi qator (`skuId` NULL) va migratsiyadan oldingi hamma qator. Mavjud qatorlar o‘zgarmaydi (jadval o‘zgarmas).
- **Qoida bitta joyda:** `costMatchesSupplierSku` (`packages/shared/src/pricing/supplier-sku.ts`). Fragment bo‘lmagan adapterning paket
  qatori faqat kodi paketning **hozirgi** kodiga aynan teng bo‘lsa narx beradi; birida kod yo‘q bo‘lsa — narx yo‘q. Eski qatorga qaytilmaydi.
  Uni API narx kitobi (kotirovka, katalog, admin preview, narx alerti), worker’ning qat’iy narx kuzatuvi, qabul qiluvchi tekshiruvi va
  HELD reconciler’i ishlatadi.
- CHECK’lar: `CostSnapshot_supplier_sku_check` — `NULL` yoki 1..128 belgi; `CostSnapshot_buypin_check` — `BUYPIN` qatorida `supplierSku` va
  `skuId` bor, valyuta `USDT` (ikkalasi ham hech qachon NULL bo‘lmaydi).
- Huquq: `ggpin_fulfillment` ga `Quote` ning faqat `id` va `costSnapshotId` ustunlarini o‘qish (`grants.sql`, `03-privileges.sql`). Worker
  ularni faqat USDT buyurtmada o‘qiydi; TON buyurtmasi (Stars, Premium) `Quote` ga umuman murojaat qilmaydi.
- Isbot: `packages/db/test/check-constraints-pricing.e2e.test.ts`, `price-book-supplier-sku.spec.ts`, `fulfill-supplier-code.spec.ts`, `order-load-quote-grant.e2e-spec.ts`,
  `e2e/flow/src/games-order-flow.e2e-spec.ts`.

### `FulfillmentAttempt.supplierOrderId` — ta’minotchining buyurtma ID’si (migratsiya `20261215120000_attempt_supplier_order_id`, D-108 (3), (4), faqat qo‘shish)

- `supplierOrderId TEXT?` — ta’minotchi o‘zi bergan ID; TON urinishlarida va eski qatorlarda `NULL`. CHECK
  `FulfillmentAttempt_supplier_order_id_check`: `NULL` yoki 1..128 belgi.
- `UNIQUE (adapter, supplierOrderId)` — bitta ta’minotchi buyurtmasi ikki urinishga tegishli bo‘lmaydi; `INDEX (adapter, createdAt)` —
  oxirgi 24 soatlik xarajat yig‘indisi (`SUPPLIER_MAX_DAILY_MICRO_USDT`).
- Trigger `FulfillmentAttempt_supplier_guard` (`ggpin_attempt_supplier_guard()`, `BEFORE INSERT OR UPDATE`, `GG001`): INSERT’da `NULL`; bir marta
  va faqat `SENDING`/`SENT`/`UNKNOWN` urinishda yoziladi; `response.supplierStatus` (`SUPPLIER_STATUS` isboti) bir marta, faqat `FAILED` bilan,
  adapter va yozilgan ID’ga mos, holati `FAILED`/`REFUNDED`; ID’li urinish `FAILED` bo‘lishi uchun shu javob yoki buyurtma `NEEDS_REVIEW` bo‘lishi shart.
- `SUPPLIER_STATUS` isboti (`adapter`, `supplierOrderId`, `status`, `observedAt`, `reason`): `COMPLETED` → DELIVERED, `FAILED`/`REFUNDED` → FAILED + REFUND;
  faqat worker va reconciler, operator emas. `AuditLog` RLS siyosati `audit_insert_fulfillment` uni urinish qatori bilan solishtiradi.
- Migratsiya jonli jadvalda qisqa `ACCESS EXCLUSIVE` lock oladi (`lock_timeout = 5s`: ololmasa hech narsa o‘zgarmaydi, qayta ishga tushiriladi).
  Deploy tartibi: migratsiya → `grants.sql` → worker.

### `Voucher` — sovg‘a kartasi kodi (migratsiyalar `20261217100000_voucher_base`, `20261217100100_voucher_delivery_guard`, D-115, faqat qo‘shish)

- Yangi ustunlar (hammasi `NULL` bo‘lishi mumkin, mavjud qatorlar o‘zgarmaydi): `attemptId` (`UNIQUE`, FK → `FulfillmentAttempt`, `RESTRICT`) — kodni
  olib kelgan xarid; `codeLast4` — oxirgi 4 harf/raqam, kod qisqa (12 tadan kam) bo‘lsa `NULL`; `keyVersion` — `codeEnc` qaysi kalit bilan
  shifrlangan; `revealedAt` — mijoz kodni birinchi ochgan vaqt (baza soati, UTC). Shifrlash qoidasi — `docs/10`.
- **Trigger `Voucher_guard`** (`ggpin_voucher_guard()`, `BEFORE INSERT OR UPDATE`, `GG001`): yangi qator qaysi holatda bo‘lsa ham `orderId` va `keyVersion` siz
  yaratilmaydi (ochiq kod va buyurtmasiz ombor qatori — rad; eski qatorlar tekshirilmaydi); kod, xesh, `codeLast4`, `keyVersion`, paket va narx hech
  qachon o‘zgarmaydi; `orderId` va `attemptId` bir marta yoziladi va mos bo‘lishi shart (buyurtma shu paketniki, urinish shu
  buyurtmaniki); `SOLD` (yaratilganda ham, keyin o‘tganda ham) — faqat buyurtma, `attemptId` va shifrlangan kod bilan; `SOLD` dan faqat
  `INVALID` ga o‘tiladi, `INVALID` — oxirgi holat; `revealedAt` bir marta, faqat `SOLD` qatorda va buyurtma `DELIVERED` bo‘lganda,
  qiymatini trigger o‘zi qo‘yadi (yuborilgan vaqt hisobga olinmaydi). `Voucher_no_delete` — qator o‘chirilmaydi.
- **CHECK’lar:** `Voucher_code_last4_check`; `Voucher_sealed_check` — `keyVersion` bor qatorda `codeHash` 64 ta hex, `codeEnc` base64 (ochiq kod adashib
  ham yozilmaydi); `Voucher_links_check` — `attemptId` yoki `revealedAt` bo‘lsa `orderId` ham bor.
- **`Order_voucher_delivered_check`** (`COMMIT` paytida): `deliveryType = VOUCHER` mahsulot buyurtmasi `SOLD` voucher’siz `DELIVERED` bo‘lmaydi. Boshqa
  mahsulotlarda funksiya `Voucher` jadvaliga umuman murojaat qilmaydi: Stars, Premium va o‘yin ID buyurtmalari yangi huquqqa ham muhtoj emas.
  Oldin `DELIVERED` bo‘lgan qatorlar tekshirilmaydi.
- **Huquqlar:** `ggpin_fulfillment` — `SELECT, INSERT`; `ggpin_api` — `SELECT` va `status`, `revealedAt`, `updatedAt` ga `UPDATE`; `ggpin_bankfeed` — yo‘q.
- Deploy tartibi: migratsiya → `grants.sql` → `verify-roles.sql`. Ikki migratsiya ataylab alohida: hech biri `Order` va `FulfillmentAttempt` ni
  birga qulflamaydi; lock qisqa, `lock_timeout = 5s`. Lock ololmay to‘xtasa (`55P03`) hech narsa o‘zgarmaydi, lekin Prisma migratsiyani «failed» deb belgilaydi:
  `migrate` konteynerida `prisma migrate resolve --rolled-back <migratsiya nomi>`, keyin deploy qayta (`deploy/RELEASE.md` §5).
- `verify-roles/06-vouchers.sql` ikki funksiya matnini (md5), `Voucher_sealed_check` ni va `codeHash` unikalligini tekshiradi; keyingi migratsiya ularni o‘zgartirsa shu fayl ham yangilanadi.
- Isbot: `packages/db/test/voucher-guards.e2e.test.ts`, `voucher-delivery.e2e.test.ts`, `packages/db/src/vouchers/voucher-migrations.test.ts`.

### `SupplierCredential`, `SupplierCredentialCheck` — ta’minotchi API kalitlari (migratsiya `20261218120000_supplier_credential`, D-120, faqat qo‘shish)

- **`SupplierCredential`** — har ta’minotchi uchun faqat qo‘shiladigan zanjir (hozir `supplier` = `BUYPIN`). Ustunlar: `id` (= shu
  tranzaksiyadagi `AuditLog` qatori id’si, FK `RESTRICT`), `supplier`, `kind` (`SET` — kalit kuchga kiradi, `REVOKE` — kalit
  olinadi), `prevId` (`UNIQUE`, FK o‘ziga, `RESTRICT` — oldingi qator), `SET` uchun `kid` (16 hex), `sealId` (UUID v4, `UNIQUE`),
  `envelope` (muhrlangan kalit, envelope v1 matni, har doim 961 belgi), `sealDigest` (matnning sha256 hex, `UNIQUE`); `createdAt`
  (baza soati, shu ta’minotchining eng yangi qatoridan keyin). Indekslar: `(supplier, createdAt)`; qisman unikal
  `SupplierCredential_chain_start_key` — `(supplier) WHERE prevId IS NULL` (har ta’minotchida zanjirni bitta qator boshlaydi).
  Zanjir boshi — vorisi yo‘q qator. Konvertni faqat worker ocha oladi (`docs/10`).
- **Trigger `SupplierCredential_guard`** (`ggpin_supplier_credential_guard()`, `BEFORE INSERT`, `GG001`): (1) o‘z audit qatori shart —
  o‘sha id, `actorType = 'ADMIN'`, `action` = `SUPPLIER_KEY_SET`/`SUPPLIER_KEY_REVOKE` (kind bo‘yicha), `targetType = 'SupplierCredential'`, `targetId` = id,
  `after.supplier` teng, `SET` da `after.sealDigest` va `after.replacesId` (kalit bo‘lishi shart; `null` — birinchi qator) = `prevId`, `REVOKE` da `after.revokedId` = `prevId`; (2) `prevId` — shu ta’minotchi
  zanjirining hozirgi boshi (`NULL` — faqat zanjir hali yo‘q bo‘lsa); `REVOKE` faqat `SET` boshdan keyin; (3) `SET` konverti — JSON
  obyekt, aynan 7 kalit, `v = 1`, `alg`, `kid` va `sealId` ustunlarga teng, `epk`/`iv`/`ct` kanonik base64url shaklida (65 va 536 bayt: oxirgi belgi alifboda 4 ga karrali — `[AEIMQUYcgkosw048]`; `epk` 0x04 bilan boshlanadi), sha256 i
  `sealDigest` ga teng (baza o‘zi hisoblaydi); (4) `createdAt` ni baza qo‘yadi. Ikki parallel yozuvchi: `prevId` va zanjir boshi
  unikalligi ikkinchisini to‘xtatadi (API’da `409 SUPPLIER_KEY_CHANGED`).
- **`SupplierCredentialCheck`** — worker qo‘llagan kalit haqida xulosa: `supplier`, `source` (`PANEL` — `credentialId` bor, `FILE` —
  `credentialId` yo‘q), `credentialId` (FK, `RESTRICT`; trigger: shu ta’minotchining `SET` qatori), `status` (`OK`, `REJECTED`,
  `DECRYPT_FAILED`, `INVALID`, `UNREACHABLE`, `DRY_RUN`), `last4` (worker ochgandan keyin hisoblaydi; `DECRYPT_FAILED`/`INVALID` da
  `NULL`, boshqasida aynan 4 ta ko‘rinadigan ASCII belgi), `createdAt` — tekshiruv vaqti (baza soati; trigger `SupplierCredentialCheck_guard`; API’da `worker.checkedAt`). Indekslar:
  `(supplier, createdAt)`, `credentialId`.
- **CHECK’lar:** `SupplierCredential_supplier_check` (`BUYPIN`); `SupplierCredential_kind_check` — `SET` da to‘rtala muhr ustuni
  shaklida (konvert 961 belgi), `REVOKE` da hammasi `NULL` va `prevId` bor, boshqa `kind` yo‘q (`NULL` ustun CHECK’dan o‘tmaydi —
  `COALESCE(…, false)`); `SupplierCredentialCheck_values_check` — yuqoridagi ro‘yxatlar va juftliklar.
- **O‘zgarmas:** ikkala jadvalda `UPDATE` va `DELETE` hamma uchun rad (`*_append_only`, `ggpin_forbid_mutation`). O‘chirish — yangi
  `REVOKE` qatori.
- **Huquqlar:** `ggpin_api` — `SupplierCredential` ga `SELECT, INSERT`, `SupplierCredentialCheck` ga `SELECT`; `ggpin_fulfillment` —
  `SupplierCredential` ga `SELECT`, `SupplierCredentialCheck` ga `SELECT, INSERT`; `ggpin_bankfeed` — yo‘q. API konvertni yozadi, lekin
  ocha olmaydi (yopiq kalit faqat worker’da); o‘qishlarda u konvert ustunini tanlamaydi.
- `verify-roles/07-supplier-keys.sql` ikki funksiya matnini (md5), uchta CHECK ni (md5), to‘rtta trigger turini va unikal indekslarni
  tekshiradi; keyingi migratsiya ularni o‘zgartirsa shu fayl ham yangilanadi.
- Isbot: `packages/db/test/supplier-credential.e2e.test.ts`, `supplier-credential-roles.e2e.test.ts`.

### `Banner` — do‘kon bannerlari (migratsiya `20261214100000_banner`, faqat qo‘shish)

- Web do‘kon katalogi ustidagi e’lonlar lentasi; OWNER admin panelda qo‘shadi, tahrirlaydi, o‘chiradi (`docs/04`
  «Bannerlar»). Ustunlar: `titleUz`, `titleRu` (1..120), `textUz?`, `textRu?` (1..300, ikkalasi birga yoki yo‘q),
  `buttonTextUz?`, `buttonTextRu?` (1..32), `href?` (≤ 512; tugmaning uchala maydoni birga yoki yo‘q), `imageSha256?` (FK →
  `MediaAsset.sha256`, `ON DELETE RESTRICT`, indeks), `icon?` (`percent | gift | star | crown | gamepad | zap`), `theme`
  (`primary | premium | accent | soft` — webda dizayn token juftligi, erkin CSS emas), `sortOrder` (0..9999, standart 0),
  `isActive` (standart `true`), `createdAt`, `updatedAt`. Indekslar: `(isActive, sortOrder)`, `imageSha256`.
- **CHECK `Banner_values_check`:** yuqoridagi uzunliklar va juftliklar; `href` — `https://` yoki bitta `/` bilan boshlanadigan
  ichki yo‘l (`//` va `/\` emas), bo‘shliq/boshqaruv belgisisiz; `theme` va `icon` ro‘yxatlari; `sortOrder` oralig‘i. API
  qo‘shimcha tekshiradi: kanonik URL, IP literal va punycode (`xn--`) xost rad etiladi.
- **Boshlang‘ich qatorlar:** migratsiya do‘kon shu kungacha o‘z matnlaridan chizgan ikki bannerni yozadi
  (`banner-default-referral` — 1 % referal, `/store/profile`; `banner-default-gift` — Premium sovg‘a,
  `/store/products/telegram-premium`), `ON CONFLICT DO NOTHING`, shuning uchun deploydan keyin sayt o‘zgarmaydi.
- **Huquqlar:** `ggpin_api` — `SELECT, INSERT, DELETE` va `id`/`createdAt` dan boshqa ustunlarga `UPDATE`; worker rollariga
  hech narsa. O‘chirilgan bannerning to‘liq holati `AuditLog.before` da qoladi (`BANNER_DELETE`).

## Seed (boshlang‘ich ma’lumotlar)

`npm run db:seed` → `packages/db`: `tsc -p tsconfig.seed.json` (`dist/seed` ga) → `prisma db seed`
(`prisma.config.ts` → `migrations.seed`). Kod: `packages/db/prisma/seed.ts` va `prisma/seed/`.

- **Yaratadi:** kategoriya `telegram`; `telegram-stars` (`TG_USERNAME`, erkin miqdor 50..100000, SKU 50/100/250/500/1000/2500)
  va `telegram-premium` (SKU 3/6/12 oy); `ProductRoute`: Stars uchun `FRAGMENT` (1, yoqilgan) va `RESELLER_STARS` (2, o‘chirilgan),
  Premium uchun `FRAGMENT` (1, yoqilgan). `markupBps` 1000, `minMarginTiyin` 0 — vaqtincha qiymat (Q8), egasi belgilaydi.
  `inputSchema` yozishdan oldin `ProductInputSchema` bilan tekshiriladi; `label` kalitlari `packages/i18n` da (`fields.tgUsername`).
- **Faqat yaratadi:** mavjud qator hech qachon qayta yozilmaydi (SKU `productId + quantity + tab` bo‘yicha topiladi), shuning uchun
  qayta ishga tushirish xavfsiz va admin kiritgan o‘zgarishni bosib ketmaydi. Bir vaqtda ikki seed advisory lock bilan ketma-ket bajariladi.
- **Faollashtirish (fail-closed):** mahsulotlar `isActive=true` bilan faqat `NODE_ENV` aniq `development` yoki `test` bo‘lsa
  yaratiladi. `production`, o‘rnatilmagan `NODE_ENV` yoki boshqa har qanday qiymat (masalan `prod`, `staging`) bo‘lsa — `isActive=false`
  (egasi admin'dan yoqadi); log qatori buni va faol demo mahsulot olish yo‘lini aytadi: `NODE_ENV=development npm run db:seed`.
  Qaror `prisma/seed/activation.ts` dagi `shouldActivateProducts` da; unit-test: `packages/db/src/seed-activation.test.ts`.
- Isbot: `packages/db/test/seed.e2e.test.ts`.

### O‘yinlar: `catalog-games` buyrug‘i (D-108)

Seed o‘yinlarni qo‘shmaydi. Ular alohida buyruq bilan, **nofaol** holda qo‘shiladi: `apps/api/src/cli/catalog-games.ts`, ma’lumot —
`apps/api/src/modules/catalog/games/games-catalog.ts` (9 mahsulot, 68 paket, har birining BuyPin kodi).

- `--apply` bo‘lmasa faqat nima qo‘shilishini ko‘rsatadi; o‘sha tranzaksiya `READ ONLY`. `--apply` ga `--markup-bps`, `--reason` va `--operator` majburiy.
  `NODE_ENV=production` bo‘lmasa `--apply` faqat dev belgisi bor yoki `_test` bazaga yozadi.
- **Faqat yaratadi:** shu slug’li mahsulot bor bo‘lsa, unga butunlay tegmaydi (paket va route’lariga ham, yetishmayotgan paketni ham qo‘shmaydi).
  BuyPin kodi boshqa mahsulotda ishlatilgan bo‘lsa, o‘sha o‘yin qo‘shilmaydi. Yangi mahsulotlar tartibda mavjudlaridan keyin turadi.
- Mahsulot, har bir paket va `BUYPIN` route’i o‘chiq. Yoqish admin panelda: route → paketlar → mahsulot. Har mahsulotga `PRODUCT_CREATE`, yangi
  kategoriyaga `CATEGORY_CREATE` audit qatori shu tranzaksiyada (`actorType` `CLI`).
- `--markup-bps` — yangi paketlar ustamasi; standart qiymati yo‘q, chunki keyin har paketda alohida tasdiqlab o‘zgartiriladi. `--sim-route` — yoqilgan `SIM_GAMES` route’i ham; faqat dev
  belgisi bor yoki `_test` bazada, production’da rad etiladi.
- **ID formasi.** Egasining qarori (2026-12-16): ID uzunligi cheklanmaydi (1–32 raqam), to‘lovdan oldin BuyPin tekshiruvi hal qiladi. ID’da harf
  bo‘lishi kalit ulangach haqiqiy ID bilan tekshiriladi. Formani panel tahrirlamaydi, buning yo‘li — `--sync-form`: **nofaol** o‘yinning
  `inputSchema` sini `games-catalog.ts` dagiga tenglaydi, boshqa ustunga tegmaydi. Standart holda faqat ko‘rsatadi, `--apply` bilan yozadi
  (`PRODUCT_UPDATE` audit, `before`/`after`). Yoqilgan mahsulot va maydon kalitlari boshqa bo‘lgan forma o‘tkazib yuboriladi. Harfli ID uchun avval
  `InputFieldSchema` ga yangi maydon turi kerak (docs/04 kontrakti).
- **«ID’ni qayerdan topaman» matni.** Qo‘shilgandan keyin `games-catalog.ts` ga yozilgan yordam matni (`helpUz`/`helpRu`) mavjud mahsulotga
  `--sync-help` bilan tushadi: faqat **ikkala tili ham bo‘sh** bo‘lgan mahsulotga, boshqa ustunga tegmaydi; mahsulot yoqilgan bo‘lsa ham (matn
  pul va formaga ta’sir qilmaydi). Panelda yozilgan matn hech qachon almashtirilmaydi (`KEPT`). Mahsulotlar qulflanadi, yozish
  `UPDATE … WHERE helpUz IS NULL AND helpRu IS NULL`, har biriga `PRODUCT_UPDATE` audit (`before`/`after`). Standart holda faqat ko‘rsatadi.
  Manbasi tekshirilmagan o‘yinda matn yo‘q (`NONE`), uni ega panelda yozadi.
- **Production.** `ggpin_api` mahsulot qo‘sha olmaydi (`grants.sql`, ataylab), shuning uchun `ops-cli` buyrug‘i emas: API image’i bir martalik
  `migrate` konteynerida, jadval egasi (`migrate.env`) bilan ishlaydi. Tartib:
  1. Deploy yoki rollback ketayotgan paytda ishlatilmaydi; u tugagach boshlanadi, buyruq tugaguncha yangi deploy boshlanmaydi.
  2. Avval backup. Xato bilan tugasa, davom etilmaydi.
  3. `--apply` siz yurgizib, ro‘yxat o‘qiladi, keyin `--apply` bilan.

```bash
sudo /opt/ggpin/backup/pre-deploy.sh --project ggpin --reason "catalog-games"
IMG=$(sudo sed -n 's/^API_IMAGE=//p' /etc/ggpin/compose.env)
sudo --preserve-env=SSH_CONNECTION env MIGRATE_IMAGE="$IMG" docker compose -p ggpin --env-file /etc/ggpin/compose.env \
  --profile migrate run --rm --no-deps -T -e SSH_CONNECTION migrate node dist/cli/catalog-games.js
# keyin oxiriga: --apply --markup-bps <ustama> --reason "<sabab>" --operator <ism>
# yordam matni: oxiriga --sync-help (ko‘rish), keyin --sync-help --apply --reason "<sabab>" --operator <ism>
```

- **Noto‘g‘ri kiritilsa.** Buyruq bitta tranzaksiya: xato bilan to‘xtasa, hech narsa yozilmagan. Yozilgani noto‘g‘ri bo‘lsa, mahsulot nofaol
  qoladi: do‘konda ko‘rinmaydi va sotilmaydi. Bazadan qo‘lda o‘chirilmaydi, backup ham tiklanmaydi (backupdan keyingi to‘lov va buyurtmalar
  yo‘qoladi). Matn, paket, narx va kod admin panelda tuzatiladi, ID formasi `--sync-form` bilan; kerak bo‘lmagan mahsulot o‘chiq turaveradi.
- Isbot: `games-form.e2e-spec.ts`, `games-help.e2e-spec.ts`, `games-catalog.spec.ts` (kodlar va miqdorlar BuyPin’ning yozib olingan javobi bilan solishtiriladi), `games-import.e2e-spec.ts`,
  `catalog-games.spec.ts`, `e2e/flow/src/games-catalog-sim.e2e-spec.ts`.

## Nima qayerda hisoblanadi

| Ko‘rsatkich              | Qayerda                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Balans                   | `SUM(LedgerEntry.amountTiyin) WHERE userId` + Redis kesh                                                                            |
| Keshbek tangalari        | `SUM(CoinEntry.coins)`                                                                                                              |
| Referal daromadi         | net: `SUM(LedgerEntry WHERE kind IN (REFERRAL_BONUS, REFERRAL_BONUS_REVERSAL))` (D-72 (13))                                         |
| Buyurtma foydasi (admin) | `priceTiyin − discountTiyin − costMinor × fx` (buyurtmadagi snapshot bilan)                                                         |
| Paket narxi (D-87)       | `resolveSkuPrice` (`money-pricing.ts`): `Sku.fixedPriceTiyin` bo‘lsa — shu narx, aks holda formula; batafsil — «Qat’iy paket narxi» |
| Hot wallet balansi       | worker, zanjirdan + `WalletSnapshot`                                                                                                |
| Karta sig‘imi (P2P)      | `cardTotals` (`@repo/db`): `PARSED CREDIT` xabarlar + band to‘lanmagan so‘rovlar                                                    |
| Kunlik to‘ldirish limiti | `usedTopupBaseSince` (`@repo/db`): `baseAmountTiyin` + so‘rovsiz review credit (D-54)                                               |
| Qo‘lda berilgan pul      | `manualCreditsSince` (`@repo/db`): musbat `ADJUSTMENT` + review `TOPUP`                                                             |

### Qat’iy paket narxi (D-87)

- `Sku.fixedPriceTiyin BigInt?` — egasining paket uchun qo‘ygan narxi (tiyin, butun so‘m, 1 so‘m..100 mln so‘m).
  `NULL` — narxni formula beradi (tannarx × kurs, ustama, minimal marja, butun so‘mga yuqoriga). `Quote` va `Order`
  da ustun yo‘q: ular faqat qulflangan `priceTiyin` ni saqlaydi, shuning uchun narx o‘zgarishi mavjud kotirovka va
  buyurtmaga ta’sir qilmaydi.
- Narx faqat `money-pricing.ts` dagi `resolveSkuPrice` da hisoblanadi (kotirovka, katalog va admin preview — bitta
  funksiya). Paket aynan sotilsa — `priceTiyin = fixedPriceTiyin`. Erkin miqdor (Stars) narxi o‘sha miqdorni narxlaydigan
  paketdan olinadi: `ceil(fixed × miqdor / paket miqdori)`, butun so‘mga yuqoriga.
- Pastki chegara (faqat qat’iy narx uchun, SA M-1): narx eng yomon holatdagi mukofotlarni (referal + keshbek + eng katta
  chegirma tier’i, `PROMO_TOTAL_MAX_BPS` = 5 %, narxdan yuqoriga yaxlitlab) berib bo‘lgandan keyin ham
  `tannarx (tiyinda, yuqoriga) + TON tarmoq to‘lovi + minMarginTiyin` ni qoplashi kerak. TON to‘lovi — bitta to‘lov uchun
  `FIXED_PRICE_TON_FEE_NANO` (0,05 TON, worker’ning standart `TON_FEE_RESERVE_NANO`), o‘sha kurs bilan so‘mga yuqoriga;
  USDT ta’minotchida 0. Shuning uchun `floor = ceil((tannarx + to‘lov + minMargin) × 10 000 / (10 000 − 500))` —
  `fixedPriceFloorTiyin` (`money-fixed-floor.ts`). `narx < floor` bo‘lsa paket sotilmaydi: kotirovka
  `503 PRICE_UNAVAILABLE`, katalogda shu paketning `fromPriceTiyin` i `null` (paket ko‘rinadi, narxsiz). Bu holat har
  o‘qishda qayta hisoblanadi, `isActive` ga hech narsa yozilmaydi. Chegaraga aynan teng narx — ruxsat. Formula narxi bu
  chegaraga tortilmaydi (mukofot va to‘lovni ustama qoplaydi, D-72 (10)). Fulfillment’dagi `maxCost` va HOLD qoidasi
  o‘zgarmaydi (`maxCostFor` kotirovka paytida, qulflangan narxdan).
- Qat’iy narxi bor paketning `quantity` si PATCH bilan o‘zgarsa, o‘sha so‘rovda `fixedPriceTiyin` ham bo‘lishi shart (yangi
  qiymat, o‘sha qiymat yoki `null`), aks holda `400 REQUIRED` (SA L-2): eski narx yangi miqdorni jimgina sotmasin.
- Chegirma kodlari (10-bosqich, hali kotirovkaga ulanmagan): chegirma qat’iy narxdan ham hisoblanadi va chegirmali summa
  baribir `floor` dan past bo‘lmasligi kerak (`maxCostFor` chegirmani hisobga oladi va past bo‘lsa kotirovka bermaydi).
- CHECK: `Sku_fixed_price_check`; ustun API roli uchun `GRANT UPDATE` ro‘yxatida (`deploy/postgres/grants.sql`).
