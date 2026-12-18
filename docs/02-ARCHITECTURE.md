# 02 — Arxitektura

## Umumiy ko‘rinish

```
                ┌──────────── Telegram ────────────┐
                │  Bot (grammY)     Mini App (/tg) │
                └──────┬──────────────────┬────────┘
                       │ webhook          │ HTTPS (initData → token)
 Brauzer ──HTTPS──► apps/web (Next.js) ───┤
                       │                  ▼
 Admin ───HTTPS──► apps/admin ──────► apps/api (NestJS)
                                          │   │
                                Postgres ◄┘   └► Redis (kesh, BullMQ, lock'lar)
                                          ▲          │ navbatlar
                                          │          ▼
                                     apps/worker (NestJS, public port yo‘q)
                                          │
              ┌───────────────────────────┼────────────────────────────┐
              ▼                           ▼                            ▼
   fragment.com (Stars/Premium)    TON tarmog‘i (hamyon)     Ta'minotchi API'lari (o‘yinlar)
                                          │
                                          ▼
                      Telegram (MTProto): Humo / Uzcard bank botlari (bank-feed)
```

## Monorepo

```
apps/
  api/      REST API, to‘lov callback'lari, bot, admin API
  worker/   yetkazish (Fragment/TON, ta'minotchilar), bank-feed (P2P to‘lovlar), narx sinxronlash, solishtirish (reconcile)
  web/      landing, web do‘kon, Mini App
  admin/    admin panel
packages/
  shared/   Zod sxemalar, tiplar, money.ts, order-state.ts, brand.ts
  db/       Prisma sxemasi, migratsiyalar, generatsiya qilingan klient
  i18n/     uz.json, ru.json
  ui/       dizayn token'lari va komponentlar
```

Prisma sxemasi `packages/db/prisma/schema.prisma`da (D-22); api va worker bitta generatsiya
qilingan klientni `@repo/db` orqali ishlatadi.

**DB sessiya limitlari (9-B M-1, D-70 Q4).** `createPrismaClient` har sessiyaga ulanish parametri
sifatida `TimeZone=UTC` va chaqiruvchi so‘ragan limitlarni beradi. Konstantalar kodda, env emas.

- **API** (HTTP, bot, API navbatlari, owner CLI): `statement_timeout` 20 s,
  `idle_in_transaction_session_timeout` 30 s (`apps/api/src/infra/prisma/api-session-timeouts.ts`).
- **Worker** (`PrismaService` va DB ochadigan CLI’lar): faqat `idle_in_transaction_session_timeout`
  120 s (`apps/worker/src/infra/prisma/worker-session-timeouts.ts`). `statement_timeout` = 0:
  reconcile, price-sync va TON skanlari uzun so‘rov yuborishi mumkin. Worker tranzaksiyalari ichida
  tashqi chaqiruv (HTTP, TON, Fragment, Redis, kutish) yo‘q.
- **Testlar va seed** limit bermaydi.
- `DATABASE_URL` da `options`, `statement_timeout`, `idle_in_transaction_session_timeout`
  parametrlari config’da rad etiladi (barcha muhitlarda). Production boot’i jonli qiymatlarni
  tekshiradi va mos kelmasa ishga tushmaydi: API 20 s / 30 s, worker 0 / 120 s.
- DB yoki rol darajasida default limit yo‘q. Prod rolga `ALTER ROLE … SET statement_timeout` (yoki
  `ALTER DATABASE … SET`) qo‘yilmaydi: u worker’ning uzun so‘rovlarini ham uzib qo‘yadi. Worker
  boot’i buni `statement_timeout ≠ 0` deb rad etadi.

## Nega worker alohida?

- **Kalitlarni izolyatsiya qilish:** TON mnemonic, Fragment cookie'lari va ta'minotchi kalitlari
  faqat worker'da. API buzilsa ham hamyonga yetib bo‘lmaydi. Xuddi shunday bank-feed Telegram foydalanuvchi sessiyasi (`BANK_FEED_*`) ham faqat worker image'ida — uning `bankfeed` rolida.
- **Ikki rol, bitta image (D-76).** Worker image ikki konteynerda ishlaydi, rolini `WORKER_ROLE` belgilaydi (production’da majburiy,
  `all` faqat dev/test): `worker` = `fulfillment` (chiquvchi qiymat: TON hamyon, Fragment, `fulfill-order`, `validate-recipient`,
  `price-sync`, `fragment-keepalive`, `reconcile:orders`) va `bankfeed` = `bankfeed` (kiruvchi qiymat: bank-feed tinglovchisi,
  `bank-message`, `card-limit`, `topup-expire`, `payment-reconcile`). Har rol faqat o‘z Nest modullarini quradi
  (`apps/worker/src/worker-role-modules.ts`), boshqa rolning sirlarini boot’da rad etadi va o‘z heartbeat kalitini yozadi
  (`worker:heartbeat` / `bankfeed:process-heartbeat`). Batafsil: `deploy/COMPOSE.md` «Roles».
- Worker'da tashqi port yo‘q; faqat Redis navbati va Postgres orqali gaplashadi.
- Yetkazish sekin va qayta urinishli ish — API so‘rovlarini bloklamasligi kerak.

## API modullari (`apps/api/src/modules`)

| Modul           | Vazifa                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| `auth`          | Mini App initData, web OTP (bot orqali), refresh, sessiyalar                                                  |
| `users`         | profil, til, telefon                                                                                          |
| `catalog`       | kategoriyalar, mahsulotlar, SKU, input sxemalari, stok                                                        |
| `pricing`       | kotirovka (quote), FX kurslari, ustama qoidalari                                                              |
| `wallet`        | ledger, balans, keshbek tangalari                                                                             |
| `orders`        | buyurtma yaratish (balansdan), ro‘yxat, tafsilot, holat oqimi (SSE yoki polling)                              |
| `recipients`    | qabul qiluvchini tekshirish (worker'ga RPC navbati orqali)                                                    |
| `payments`      | P2P to‘ldirish so‘rovi, karta puli, havola tokeni, tekshiruv navbati (provayder adapterlari — keyinroq, D-04) |
| `referrals`     | havolalar, bog‘lanish, bonus hisoblash                                                                        |
| `promo`         | bonus kodlar, chegirma kodlari                                                                                |
| `notifications` | bot orqali xabarlar (outbox)                                                                                  |
| `telegram`      | bot handlerlari, webhook                                                                                      |
| `admin`         | admin auth, rollar, audit, barcha boshqaruv endpointlari                                                      |
| `health`        | ready/live                                                                                                    |

## Worker modullari (`apps/worker/src`)

| Modul                 | Vazifa                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fulfillment`         | `fulfill-order` navbati, holat oqimi, adapter router (asosiy + zaxira)                                                                                                                                            |
| `adapters/fragment`   | Stars, Premium; sessiya (cookie jar, keep-alive)                                                                                                                                                                  |
| `adapters/<supplier>` | o‘yin ta'minotchilari (keyingi bosqichlarda)                                                                                                                                                                      |
| `ton`                 | hamyon, seqno lock, yuborish, tasdiqlash, balans                                                                                                                                                                  |
| `recipients`          | `validate-recipient` navbati (username/ID tekshiruvi)                                                                                                                                                             |
| `pricing-sync`        | Fragment narxi, TON/USDT kursi, ta'minotchi narxlari (cron)                                                                                                                                                       |
| `reconcile`           | buyurtma reconciler'i (`reconcile:orders`: TON transferlari, NEEDS_REVIEW, HELD, kech zanjir faktlari, yo‘qolgan effektlar; docs/06 «5-faza S9»); kunlik `payment-reconcile` (bank xabarlari tarixini qayta skan) |
| `bank-feed`           | MTProto tinglovchi (Humo/Uzcard botlari), parserlar, `bank-message` ishlovchisi (moslashtirish + TOPUP), `topup-expire`, `notify-bankfeed` job'lari                                                               |
| `alerts`              | egaga Telegram ogohlantirishlari (hamyon kam, sessiya o‘ldi, navbat tiqildi)                                                                                                                                      |

## Navbatlar (BullMQ)

| Navbat               | jobId                                                                             | Ishlovchi | Qayta urinish                                                                    |
| -------------------- | --------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------- |
| `fulfill-order`      | `orderId`                                                                         | worker    | 5 marta, eksponensial; noma'lum natija → NEEDS_REVIEW                            |
| `validate-recipient` | `vr-sha256(product + normallashgan input + 60 s oyna)` (D-61)                     | worker    | 1 marta, API 10 s kutadi; limiter 1/s, concurrency 10 (D-61)                     |
| `price-sync`         | cron                                                                              | worker    | —                                                                                |
| `fragment-keepalive` | cron 20 daq                                                                       | worker    | —                                                                                |
| `reconcile`          | scheduler id `reconcile:orders` (har `ORDER_RECONCILE_EVERY_MS`, standart 10 daq) | worker    | —                                                                                |
| `bank-message`       | `bm-<BankMessage.id>`                                                             | bankfeed  | 5 marta, eksponensial 2 s; concurrency 1 (zanjir tartibi)                        |
| `card-limit`         | `cl-<BankMessage.id>`                                                             | bankfeed  | 8 marta, eksponensial 2 s; tugasa alert `limitCheckFailed`                       |
| `topup-expire`       | cron har 1 daq                                                                    | bankfeed  | —                                                                                |
| `notify`             | `topup-<paymentId>`, `order-<orderId>-<event>`, `alert-<kind>-<refId>`            | api       | 5 marta, eksponensial 2 s; payload faqat id'lar, matnni API render qiladi        |
| `notify-fulfillment` | `notify` bilan bir xil format                                                     | api       | `notify` bilan bir xil; producer — faqat fulfillment roli                        |
| `notify-bankfeed`    | `notify` bilan bir xil format                                                     | api       | `notify` bilan bir xil; producer — faqat bankfeed roli                           |
| `tg-outbox`          | `messageId`                                                                       | api       | 429 → `retry_after`                                                              |
| `payment-reconcile`  | cron 03:00 Asia/Tashkent                                                          | bankfeed  | 3 marta, eksponensial 60 s, keyin alert `reconcileFailed`; MTProto → api'da emas |
| ↳ `bank-text-purge`  | cron 03:30 Asia/Tashkent (shu navbat)                                             | bankfeed  | 3 marta; xom matn `text = NULL` partiyalab, alert yo‘q (`purgeOverdue`)          |

### Har jarayon qaysi navbatni ochadi (P11-S6)

BullMQ `Queue` ochilganda `bull:<navbat>:meta` ga yozadi. Rol bo‘yicha Redis ACL esa boshqa rolning kalitlarini
`NOPERM` bilan rad etadi. Shuning uchun har jarayon faqat o‘z navbatlarini ro‘yxatdan o‘tkazadi:
`QUEUES_BY_PROCESS` (`packages/shared/src/queues.ts`) → `QueueModule.forRole` (api va worker).
Ro‘yxatda yo‘q navbatga `@InjectQueue` qilinsa, Nest boot’i yiqiladi (provider yo‘q). `WORKER_ROLE=all` (dev/test) —
ikkala worker rolining birlashmasi. Wiring testlari: `apps/worker/src/__tests__/worker-queue-wiring.spec.ts`,
`apps/api/src/infra/queue/__tests__/queue.module.spec.ts`.

| Navbat                                                            | Qo‘yadi (producer)                                                                                                                                                                                                | O‘qiydi (consumer)                                                        |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `fulfill-order`                                                   | api `fulfill-order-enqueuer.ts` (+ watchdog o‘qiydi: `watchdog.repository.ts`); fulfillment `fulfill-enqueuer.ts`                                                                                                 | fulfillment `fulfill-order.processor.ts`                                  |
| `validate-recipient`                                              | api `recipient-check.client.ts` (+ `QueueEvents`)                                                                                                                                                                 | fulfillment `validate-recipient.processor.ts`, `recipient-job-sweeper.ts` |
| `price-sync`, `fragment-keepalive`, `reconcile`                   | fulfillment `price-sync.scheduler.ts`, `fragment-keepalive.scheduler.ts`, `order-reconcile.scheduler.ts`                                                                                                          | fulfillment (shu modullarning `*.processor.ts`)                           |
| `bank-message`, `card-limit`, `topup-expire`, `payment-reconcile` | bankfeed `ingest.service.ts`, `orphan-requeue.service.ts`, `card-limit-scheduler.ts`, `topup-expire.scheduler.ts`, `payment-reconcile.scheduler.ts`                                                               | bankfeed (shu modullarning `*.processor.ts`)                              |
| `notify`                                                          | api: `order-notify.producer.ts`, `order-admin-effects.ts`, `order-reward-effects.ts`, `payments-alerts.ts`, `review-effects.ts`, `wallet-frozen-alert.ts`, `worker-down.watchdog.ts`, `bankfeed-down.watchdog.ts` | api `notify.worker.ts`                                                    |
| `notify-fulfillment`                                              | fulfillment: `fulfillment-notifier.ts`, `ton-notifier.ts`, `fragment-notifier.ts`, `reconcile-notifier.ts`, `delivery-reward-effects.ts`                                                                          | api `notify.worker.ts`                                                    |
| `notify-bankfeed`                                                 | bankfeed: `bank-feed-notifier.ts`                                                                                                                                                                                 | api `notify.worker.ts`                                                    |
| `tg-outbox`                                                       | faqat api `tg-outbox.enqueuer.ts` (workerlar hech qachon yozmaydi)                                                                                                                                                | api `tg-outbox.worker.ts`                                                 |

**Nega notify uchga bo‘lingan (Q2 = B).** Navbatga yozish huquqi uni to‘liq boshqarishni bildiradi: kutayotgan job’ni
o‘chirish ham, uni `completed` ga ko‘chirish ham shunga kiradi. Bo‘linmasa, buzilgan worker api’ning `workerDown` /
`bankfeedDown` alertini egasiga yetmasdan o‘chira olardi.

**Dedupe uch navbat orasida (variant E, `packages/shared/src/notify-producers.ts`, api `notify-router.ts`).**

- Bitta navbat ichida dedupe avvalgidek ishlaydi: jobId = `notifyJobId(data)`, tugagan job’lar `NOTIFY_DEDUPE_SEC`
  (30 kun) saqlanadi.
- Ikki worker roli bir xil turni qo‘ymaydi, shuning uchun bir xil jobId’ni hech qachon qurmaydi. Bu test bilan
  isbotlangan: `FULFILLMENT_NOTIFY_ALERTS` ∩ `BANKFEED_NOTIFY_ALERTS` = ∅, mijoz turlari ham kesishmaydi.
- api ↔ fulfillment kesishmasi ataylab qilingan. Reconciler’ning audit-effects sweep’i (`audit-effects.step.ts`)
  api yozgan audit qatorlaridan aynan o‘sha id’larni qayta qo‘yadi: `alert-adminAction-<auditId>`,
  `alert-reviewResolved-<orderId>_<auditId>`, `alert-tonWalletCompromised-<transferId>`,
  `order-<orderId>-delivered|refunded`. Shuning uchun **api navbati ustun**:
  - worker navbatidagi job uchun api `notify` da shu jobId’li job bor-yo‘qligi tekshiriladi (istalgan holat,
    `Job.fromId`). Bor bo‘lsa, worker nusxasi tashlanadi. api’ning o‘z job’lari hech qachon worker navbatiga qarab
    tashlanmaydi.
  - worker navbatidan kelgan job, agar o‘sha rol bu turni hech qachon qo‘ymasa (api-only: `workerDown`,
    `bankfeedDown`, `queueStuck`, `walletFrozen`, `cardDraining`, `cardReservedHigh`, `ORDER_ACCEPTED`…), tashlanadi
    va `logger.error` ga yoziladi (faqat tur va navbat).
  - jobId `notifyJobId(data)` ga teng bo‘lmasa, bu ham rad etiladi.
  - worker navbatidan kelgan payload sxemaga mos kelmasa, router uni o‘zi rad etadi (`refused: invalid payload on
<navbat>`, id’siz) va consumer’ga uzatmaydi.
  - **Rad etish = job `failed` (CR #2, round 3).** Har rad etishda `logger.error` (faqat tur va navbat, id’siz) va
    `NotifyJobRefusedError` (`UnrecoverableError`) tashlanadi: job qayta urinilmaydi, `failed` to‘plamida 7 kun
    turadi, operator uni ko‘rib qo‘lda qayta ishga tushira oladi. `api-has-it` holati `completed` bo‘ladi.
  - **Eskirgan xabar rad etish emas (CR #3, round 4).** Voqea eskirgan (`stale-notice`: 48 soatdan eski to‘lov,
    yetkazish yoki qaytarish; holati o‘zgargan review) yoki refId davri o‘tib ketgan (`stale-ref`) job `logger.warn`
    (`outcome=stale`) bilan `completed` (`dropped-stale`) bo‘ladi: reconciler poygasi yoki uzoq to‘xtagan api
    oddiy holat, xato emas. `bad-ref`, `no-subject`, `no-audit`, `bad-notice` (noto‘g‘ri provider, qaytarish
    yozuvi yo‘q) esa avvalgidek `failed` + `logger.error`. Faqat o‘tmish eskiradi (SA L-3, round 5): kelajakdagi
    davr (joriy+2 va undan keyin) `bad-ref`, skew’dan (5 daqiqa) ortiq kelajakdagi sana `bad-notice` — rad.
  - **Kechikkan kritik alert yo‘qolmaydi (SA M-1, round 5).** Qatorsiz kritik alert (`listenerStopped`,
    `listenerDown`, `foreignChat`, `bankChatAnomaly` va workerCritical sinfidagi boshqa qatorsizlar) `stale-ref`
    bo‘lsa ham o‘z matni bilan yetkaziladi (`outcome=late-critical`), lekin manba, tur va api soati bo‘yicha bittadan
    (api’ning `SET NX notify:stale:<source>:<kind>:<api-soat>`, faqat api yozadi). Uzoq api uzilishidan keyin ham ega
    tinglovchi to‘xtaganini bilib oladi. Buzilgan rol bundan foyda ko‘rmaydi: shu bitta alertni joriy soatda baribir
    yubora olardi. Oddiy (normal) va qatorli eskirgan job’lar avvalgidek warn + `completed`.
  - **Baza uzilishi kutib turiladi (CR #1, rounds 4–5, `notify-defer.ts`, `notify-infra-error.ts`).** Worker
    navbatidagi job **infratuzilma** xatosiga uchrasa, urinish sarflanmaydi: job `moveToDelayed` + `DelayedError`
    bilan 15–30 s ga qaytariladi va qayta-qayta shunday, 48 soat (`WORKER_NOTICE_MAX_AGE_MS`) davomida; shunday qilib
    uzoq baza uzilishida ham `messageStuck` / `effectsFailed` kabi oxirgi chora alertlari yo‘qolmaydi. Infratuzilma —
    ijobiy ro‘yxat: Prisma ulanish xatolari (`P1001`, `P1002`, `P1008`, `P1017`, `P2024`, `P2037`, init xatosi),
    adapter-pg ulanish turlari va `08*`/`57P0x`/`53300` SQLSTATE, ioredis (`Connection is closed.`,
    `MaxRetriesPerRequestError`), `ECONN*`/`ETIMEDOUT`/`EPIPE`/DNS kodlari, `cause` zanjiri 4 qavatgacha. Qolgan
    hammasi (`TranslationError`, `ZodError`, `TypeError`, rad etish, `UnrecoverableError`, `OWNER_ALERT_CHAT_ID`
    yo‘qligi) kutilmaydi — oddiy urinishlar (5 ta). 48 soat producer’ning `job.timestamp` idan emas, api birinchi
    marta ko‘rgan paytdan sanaladi (`SET NX notify:defer:<queue>:<id> <api-now> EX 49h GET`, faqat api yozadi; SA L-1):
    kelajak yoki NaN timestamp cheksiz kutishni sotib ololmaydi. Belgini o‘qib bo‘lmasa — xato o‘z holicha qoladi.
  - **Failed to‘plami api tomonidan chegaralanadi (CR #4, round 4).** api’ning har notify Worker’i producer’lar
    `removeOnFail` ini (7 kun / 5 000) zaxira sifatida oladi; `NotifyFailedSweeper` esa boot’da va har soatda
    `notify-fulfillment` va `notify-bankfeed` da `clean(7 kun, 5000, 'failed')` ni bajaradi (to‘la partiya
    kelsa yana, ko‘pi bilan 10 marta).
- **refId shakli va subject qatori (audit L-1, `packages/shared/src/notify-worker-refs.ts`).** Worker navbatidan
  kelgan har tur uchun refId o‘z producer’i yasaydigan aniq regex’ga mos bo‘lishi kerak (qator id’lari cuid2
  `[a-z0-9]{20,32}`, kompozitlar aniq qolip). Matn qatorga tegishli bo‘lgan turlarda (order, tonTransfer,
  walletSnapshot, auditLog, paymentReview, bankMessage, topupCard, payment) shu qator bazada borligi tekshiriladi
  (`notify-worker-guard.ts`). Mos kelmasa — rad. Shunday qilib xom yoki to‘qilgan refId egasi matniga tushmaydi.
  Worker manbali alert oxirgi urinishda ham fallback matnga o‘tmaydi (audit I-2): qator o‘qilmasa, job `failed`
  (baza uzilishi esa kutib turiladi, CR #1 yuqorida).
  **Davr yangiligi (SA M-1r (b), round 4, `packages/shared/src/episode-periods.ts`).** refId’dagi soat yoki davr
  (`foreignChat`, `listenerDown`, `listenerStopped`, `bankChatAnomaly` soati; `accountBound` /
  `authorizationsBaseline` soati; `needsReview` `_lock_<PERIOD>`, `reconcileGuardRefused` `review|ton|held_<PERIOD>`
  va `heldlate|heldlive_<PERIOD>`, `tonConsumedUnmatched` `_cu_<PERIOD>`) faqat {joriy−1, joriy, joriy+1} bo‘lsa
  qabul qilinadi (api soati, job bajarilgan paytda). Davr uzunliklari (`EPISODE_PERIOD_MS`) producer va guard uchun
  bitta jadvalda (shared), shuning uchun refId qaysi davrni ko‘rsatishi cheklangan: eski davrlar bilan «yoqilg‘i» yo‘q.
  `reconcile*` ning `yyyymmdd` kuni Toshkent bugungi kuni ± 1 bo‘lishi kerak (haqiqiy sana; eskisi `stale-ref`,
  ertadan keyingisi rad), `listenerDown` ning `downSince` i 7 kundan eski bo‘lsa `stale-ref` (round 6, SA R5-3:
  uzoq to‘xtagan listener’ning halol alerti rad emas, eski davr), 5 daqiqa skew’dan ortiq kelajakda bo‘lsa
  `bad-ref` (rad) — round 5, 7-band. Shu tekshiruv bazani o‘qishdan oldin bajariladi; o‘tgan davr `stale-ref` (warn +
  `completed`, kritik qatorsizlar uchun yuqoridagi istisno), kelajakdagi davr `bad-ref` (rad). Bu davr ichidagi
  id’lar SONINI cheklamaydi (`downSince` va `newAuthorization` hash’i erkin raqamlar): uni api’ning soatlik
  cheklovi ushlaydi (pastda).
  **Qatorsiz alertlarning soatlik cheklovi (round 5–6, `notify-router.ts`, `notify-rowless-caps.ts`).** Worker
  navbatidan kelgan, guard’dan o‘tgan qatorsiz owner alert manba, tur va api soati bo‘yicha cheklangan sondagi
  **job**lar uchun render qilinadi. Kalit `notify:cap:<source>:<kind>:<api-soat>` — job id’lar to‘plami (SET, faqat
  api yozadi, 2 soat TTL), bitta atomar Lua skript: job id to‘plamda bo‘lsa — o‘tadi; aks holda `SCARD < limit`
  bo‘lsa `SADD` + `EXPIRE` va o‘tadi; aks holda cheklangan. Shuning uchun bitta job’ning qayta urinishlari (render
  xatosi, baza yoki Redis uzilishi, fan-out’da bitta qabul qiluvchining xatosi) yangi o‘rin olmaydi va to‘la soatda
  ham o‘tadi (round 6, CR #1 / SA R5-1). Kechikkan kritik alertning claim’i ham job’ga bog‘langan:
  `SET notify:stale:… <jobId> NX GET` — oldingi qiymat yo‘q yoki shu job bo‘lsa o‘tadi, enqueue’i bir marta Redis
  xatosi bilan tushgan alert keyingi urinishda yetadi. Ortig‘i matnsiz `logger.warn` (`outcome=capped`) va job
  `completed` (`dropped-capped`). Limit = max(6, 2 × halol soatlik maksimum), turlar bo‘yicha:

  | Tur                                                                                     | Halol maksimum / soat       | Limit |
  | --------------------------------------------------------------------------------------- | --------------------------- | ----- |
  | `bankChatAnomaly`                                                                       | 6 (2 bot × 3 sabab)         | 12    |
  | `listenerStopped`                                                                       | 6 (sabab bo‘yicha bittadan) | 12    |
  | `newAuthorization`                                                                      | 3                           | 6     |
  | `foreignChat`, `fragmentSessionDead`, `fragmentSessionRestored`, `fragmentAdapterDown`  | 2                           | 6     |
  | `listenerDown`, `accountBound`, `authorizationsBaseline`, `reconcileOk/Mismatch/Failed` | 1                           | 6     |

  Jadval kodda bitta joyda (`ROWLESS_HONEST_HOURLY_MAX`), har bir raqamning izohi producer bilan birga.
  Qatorli alertlar, mijoz xabarlari va api’ning o‘z navbati sanalmaydi; kechikkan kritik alert o‘z claim’i bilan
  (soatiga bitta) o‘tadi.
  **Qoldiq xavf:** qatorsiz turlarda shakl va davr tekshiriladi, mazmun emas — `fragmentSessionDead`,
  `fragmentSessionRestored`, `fragmentAdapterDown` (S8 2-tur: fulfillment roli prodyuseri, refId `<SHAPE|PAYEE>_<UTC kun>`), `foreignChat`, `listenerDown`, `listenerStopped`, `bankChatAnomaly`, `accountBound`,
  `authorizationsBaseline`, `newAuthorization`, `reconcileOk`, `reconcileMismatch`, `reconcileFailed`. Buzilgan
  worker shu turlarda joriy davr ichida soxta (lekin to‘g‘ri shakldagi) alert yubora oladi; matnda faqat
  soat/kun/hash kabi raqamlar bo‘ladi; soni tur bo‘yicha soatlik limit bilan cheklangan (yuqoridagi jadval). `newAuthorization` hash’ida
  davr yo‘q (har yangi sessiya yangi id), uni faqat soatlik cheklov ushlaydi. api backlog’i 1–2 soatdan oshsa (api uzoq to‘xtagan),
  qatorsiz oddiy alertlar warn bilan tashlanadi; kritiklari esa soatiga bittadan o‘z matni bilan yetadi (SA M-1).

- **Worker’dan kelgan mijoz xabarlari (audit L-2, round 3, `notify-worker-notices.ts`).** `TOPUP_CREDITED` /
  `TOPUP_LATE_CREDITED` faqat `provider = P2P_CARD` va `confirmedAt` 48 soatdan (`WORKER_NOTICE_MAX_AGE_MS`) eski
  bo‘lmagan to‘lov uchun; `ORDER_DELIVERED` — `deliveredAt` 48 soat ichida; `ORDER_REFUNDED` — buyurtmaning `REFUND`
  ledger yozuvi (`LedgerEntry.createdAt`, `ORDER/<orderId>/REFUND`) 48 soat ichida (SA L-6, round 4: fulfillment
  ko‘tara oladigan `updatedAt` emas); `ORDER_REVIEW` — holat `NEEDS_REVIEW` yoki `HELD` va `updatedAt` 48 soat
  ichida; `ORDER_ACCEPTED` — hech qachon. api’ning o‘z xabarlari o‘zgarishsiz.
- **Worker’dan kelgan `adminAction` / `reviewResolved` (`packages/shared/src/notify-worker-audit.ts`).** Bu ikki
  alert audit qatoriga ishora qiladi, shuning uchun api qatorni o‘qib tekshiradi:
  - `adminAction`: qatorni operator yozgan (`actorType` = `CLI` yoki `ADMIN`); harakat sweep qayta o‘ynaydigan
    to‘rttadan biri, o‘z target turida (`hasOrderEffects`); qator 48 soatdan (`WORKER_AUDIT_MAX_AGE_MS` = sweep oynasi 24 soat + 24
    soat zaxira) eski emas va 5 daqiqadan ortiq kelajakdan emas (DB va api soatlari farqi). Zaxira sababi (CR #3):
    sweep qatorni job **qo‘shilganda** 24 soat oynasida o‘qiydi, api esa job **bajarilganda** o‘lchaydi — api o‘chgan,
    bot o‘chiq yoki backoff bilan qayta urinishlar bu orani uzaytiradi;
  - `reviewResolved`: `<orderId>_<auditId>` dagi `auditId` aynan shu buyurtmaning `ORDER_REVIEW_RESOLVE` qatori
    (reconciler’ning `SYSTEM` qatori ham bo‘ladi).

  Shart bajarilmasa, job rad etiladi (`failed`) va `logger.error` ga yoziladi (faqat tur va navbat). api’ning o‘z nusxalari
  tekshirilmaydi: api `adminAction` ni karta va to‘lov harakatlari uchun ham ko‘taradi.

- **Outbox ustuvorligi manbaga qarab (audit M-1).** Kritik alert api navbatidan kelsa va egasining bir martalik kodi
  (`enqueueEphemeral`) — `critical` (1). Xuddi shu turlar worker navbatidan kelsa — `workerCritical` (2). Oddiylar —
  `normal` (10), manbadan qat’i nazar. api kritik job va kod hech narsa band qilmaydi: gate ochilishi bilan (`PTTL`)
  qaytadi va har band qilingan job’dan oldin o‘tadi.
- **Chat slotlari (audit M-1, SA M-1r / L-5, CR #2, round 4, `tg-outbox.slots.ts`).** Chat vaqti 1,1 s lik
  slotlar to‘ri (`tg-outbox:chat:<id>:grid` ZSET, `:lanes` va `:seen` HASH; Redis `TIME` bilan, bitta Lua):
  - **Slot job qo‘shilganda band qilinadi** (`TgOutboxEnqueuer`) va job shu slotgacha `delay` bilan qo‘shiladi,
    shuning uchun navbati kelmaguncha hech qachon `active` bo‘lmaydi va global limiter (25/s) token’ini yemaydi.
    Bitta chatga sekundiga 50 ta worker kritik alerti 20 s davomida kelsa ham boshqa chatdagi mijoz xabari 3 s ichida
    yetadi (`tg-outbox-lanes.e2e-spec.ts`).
  - **Tartib (CR #2).** Job faqat chatida undan oldingi slotli job kutmayotgan bo‘lsa va gate ochiq bo‘lsa yuboradi
    (`turn`); aks holda `gate PTTL + 20 ms + oldindagilar × 1,1 s` kutadi va slotini saqlaydi. Gate’ni yutqazgan
    job qatorning oxiriga o‘tmaydi: bitta chatning xabarlari navbat tartibida, ≥ 1 s oraliq bilan, taxminan sekundiga
    bittadan chiqadi. Gate (`SET NX PX 1000`) o‘zgarmagan.
  - **Manba bo‘yicha qatorlar (SA L-5, round 4; SA M-2, round 5).** Besh qator: `wc:fulfillment`, `wc:bankfeed`
    (worker kritiklari), `n:api`, `n:fulfillment`, `n:bankfeed` (oddiylar, har worker roliga alohida — bankfeed
    oqimi fulfillment’ning oddiy alertlarini ushlab turmaydi). i-slot `i mod 5` qatoriga tegishli; qator hozirdan 5 slot
    ichida istalgan bo‘sh slotni, undan keyin faqat o‘z slotlarini oladi, har doim o‘zining oxirgi slotidan keyin. Bir
    manbaning oqimi keyingi bir necha slotni, keyin har beshinchisini egallaydi: boshqa qatordagi xabar oqim uzunligini
    emas, bir necha slotni kutadi. Har yozuvdan keyin (`HSET seen` ham) uchala kalitga TTL qo‘yiladi (CR #3, round 5).
    Slot to‘ri deterministik tekshiriladi: `tg-outbox.slots.e2e-spec.ts`.
  - Slotsiz job (tarmoq xatosidan qayta urinish, 429, eski job) ishga tushganda birinchi bo‘sh slotni oladi. Vaqti
    o‘tganiga 5 s bo‘lgan va qaytmagan job’ning sloti unutiladi.

  **Qoldiq xavf (round 4):** api kritik alert band qilingan job’ni bir gate oralig‘iga surishi mumkin (tartib slot
  bo‘yicha saqlanadi); yolg‘iz qolgan qator portlashdan keyin 5,5 s da bitta xabar yuboradi (bitta mijozga ko‘p
  xabar sekinroq chiqadi); bitta chatga oqim shu chatning o‘z qatorini uzaytiradi; producer bo‘yicha alohida tezlik
  cheklovi yo‘q. Redis va Node soatlari farqi (WSL’da Redis soati ~3 s orqaga sakraydi) bitta job’ni bir marta
  kechiktirishi mumkin, tartibni buzmaydi. Uzoq uzilishdan keyin vaqti o‘tgan delayed job’lar birdan chiqadi (CR #10):
  ular global limiter (25/s) va chat gate’i orqali o‘tadi, lekin bir necha o‘nlab soniya (~40 s) navbat zich bo‘ladi.

- **Boshqa rollar kalitlarini o‘qish chegaralangan (SA L-7, round 4, `infra/redis/bounded-read.ts`).**
  `bankfeed:heartbeat`, `fragment:health` va `adapter:health:BUYPIN` (admin katalogidagi yo‘nalish holati) ni api `GET` bilan emas, `GETRANGE key 0 63` bilan (`worker:heartbeat` faqat `EXISTS`)
  o‘qiydi: buzilgan rol u yerga megabaytlar yozsa ham api’ga 64 baytdan ortiq kelmaydi. 64 bayt va undan uzun qiymat
  yaroqsiz (fail-closed: heartbeat yo‘q, fragment `down`, adapter holati `UNKNOWN`). ACL o‘zgarmagan (`GETRANGE` / `STRLEN` o‘qish buyruqlari,
  `%R~` ruxsat beradi; `redis-acl-keys.roles-spec.ts`). `CLIENT NO-EVICT` ishlatilmaydi.
- **SA round 3 qoldiq xavflari (P11-S6).**
  1. Qatorsiz alert turlari faqat shakl va davr bo‘yicha tekshiriladi (yuqorida); M-2 (mustaqil kunlik tekshiruv)
     gacha buzilgan worker soxta `reconcileOk` yubora oladi (`reconcile*` kuni endi Toshkent bugungi kuni ± 1).
  2. tg-outbox jobId dedupe’i 1 kun / 1000 job saqlanadi; u siqib chiqarilgach, 48 soatlik oynadagi worker replay’i
     takror xabar chiqarishi mumkin. Qatorli owner alertlarida (`needsReview`, `tonBounced` va h.k.) yangilik
     tekshiruvi yo‘q: qator bor ekan, dedupe’dan siqib chiqarilgach replay chegarasiz; rolning o‘zi ko‘p job bilan
     1000 lik chegarani siqib chiqara oladi.
  3. Redis butun instansiya bo‘yicha DoS (xotira, `maxclients`) — rol ACL’i buni to‘liq yopmaydi; tashqi monitoring.
     Shu jumladan (SA I-2): rol 8 MB gacha payload yozib, api Worker ulanishini (xotira / client-output-buffer
     chegarasi orqali) uzdira oladi.
  4. Redis Lua sandbox CVE’lari: ishga tushirishdan oldin versiya tekshiruvi.
  5. Rol o‘z navbatidagi job’larni va izlarni o‘chira oladi (iz yo‘qotish).
  6. BullMQ yangilanganda «confused deputy» tekshiruvi (Lua skriptlar ACL’ga qarshi) qayta o‘tkaziladi.
  7. Dedupe poygasi: api o‘z enqueue’ini commit’dan 2 daqiqadan ko‘proq kechiktirsa (pastda).
  8. Qatorsiz turlarda rol joriy davr ichida har xil refId bilan (`listenerDown` ning `downSince` raqami,
     `newAuthorization` hash’i) alert yasay oladi, lekin api ularni tur bo‘yicha soatlik limitdan (jadval, 6 yoki 12)
     ortiq render qilmaydi; ortig‘i job `completed` (`dropped-capped`), faqat warn. Buzilgan rol limitni to‘ldirib
     o‘z alertini (masalan, shu soatdagi haqiqiy `listenerDown`) baribir bostira oladi — yangi imkoniyat yo‘q (u
     alertni umuman yubormasligi ham mumkin edi), kalit source bo‘yicha, boshqa rolga ta’siri yo‘q; soxta va haqiqiy
     alertni api ajrata olmaydi. Round 5’dagi qo‘shimcha xavf (SA R5-1: bitta job’ning qayta urinishlari yoki fan-out
     xatosi `INCR` bilan o‘rin yeb, halol alertni bostirishi) round 6’da yopildi — o‘rin job id’ga bog‘langan.
     Soat chegarasi: api backlog’i soat chegarasidan o‘tsa, oldingi soatning job’lari yangi soat kalitida sanaladi
     (kalit api soati bo‘yicha), shuning uchun chegarada bir soatda ko‘pi bilan 2 × limit render bo‘lishi mumkin;
     backlog 1–2 soatdan oshsa oddiy qatorsiz alertlar `stale-ref` bilan tashlanadi (yuqorida).
  9. Rol doirasidagi noto‘g‘ri xatti-harakat (o‘z ruxsat etilgan turlarida yolg‘on) texnik vosita bilan to‘liq ushlanmaydi.
  10. (SA I-6) Rollar alert ishora qiladigan subject qatorlarini o‘zlari yarata oladi (bankfeed — `BankMessage`,
      `PaymentReview`; fulfillment — `AuditLog` `SYSTEM` qatori): qator mavjudligi tekshiruvi refId to‘qilmaganini
      isbotlaydi, voqea haqiqiyligini emas. DB rollari va CHECK/trigger’lar bu yozuvlarni cheklaydi, to‘liq emas.
- **Parallellik.** api `notify` navbati 5 ta job’ni, `notify-fulfillment` va `notify-bankfeed` 2 tadan job’ni bir
  vaqtda bajaradi (`NOTIFY_WORKER_CONCURRENCY`).
- **Qoldiq poyga.** api o‘z enqueue’ini commit’dan 2 daqiqadan (`AUDIT_EFFECTS_MIN_AGE_MS`) ko‘proq kechiktirsa
  (masalan, Redis uzilishida) va worker replay’i undan oldin ishlansa, xabar ikki marta chiqishi mumkin. tg-outbox
  jobId dedupe’i buni qisman ushlaydi: u 1 kun yoki 1000 ta job saqlanadi.
- **Saqlash.** `notify` completed: 30 kun / 200 000 ta, failed: 7 kun / 5 000 ta. Sweep oynasi — 24 soat. Failed’lar
  24 soat ichida 5 000 tadan oshsa, api’ning eski failed job’i o‘chib ketadi va worker nusxasi qayta ishlanadi.
- Notify navbatlari uchun stuck-watchdog yo‘q. `queueStuck` faqat `fulfill-order` ni kuzatadi.

## Asosiy oqim: Stars xaridi

1. Mini App → `POST /recipients/validate {productId, input}` → API navbatga qo‘yadi → worker
   Fragment'dan qidiradi → ism/rasm qaytadi (API kutadi, 10 s gacha).
2. Mini App → `POST /quotes {skuId | quantity, recipientToken}` → narx, 10 daqiqa.
3. Mini App → `POST /orders {quoteId}` + `Idempotency-Key` → bitta tranzaksiyada: hamyon qulfi,
   balans tekshiruvi, `Order(PAID)` + `LedgerEntry(PURCHASE)` → commit → `fulfill-order` navbati.
4. Worker: qulf → urinishlar tekshiruvi → narxni qayta tekshirish → limitlar → Fragment init →
   TON tranzaksiya imzosi va yuborish → tasdiq → `DELIVERED`.
5. API → bot orqali xabar; Mini App holatni polling/SSE bilan ko‘radi.

## Autentifikatsiya

| Kanal    | Usul                                               | Sessiya                                                                   |
| -------- | -------------------------------------------------- | ------------------------------------------------------------------------- |
| Mini App | `initData` HMAC (server)                           | Bearer token (1 soat), xotirada; muddati tugasa initData qayta yuboriladi |
| Web      | bot orqali OTP (6 xona)                            | httpOnly cookie: access 15 daq + refresh 30 kun (rotatsiya)               |
| Admin    | alohida OTP (`admin_` deep link) + allowlist + rol | `adm_session` cookie, 8 soat / 1 soat harakatsizlik                       |

## Deploy (VPS, D-20)

- O‘z VPS'imizda Docker Compose. Konteynerlar: `api` (public), `worker` va `bankfeed` (bitta worker image, ikki rol,
  public port yo‘q), `web` (public), `admin` (alohida subdomen), `postgres`, `redis`; `migrate` — bir martalik deploy qadami.
- Tashqariga faqat reverse proxy (TLS) ochiq; Postgres va Redis faqat ichki tarmoqda.
- Ta'minotchilar IP whitelist so‘rasa, VPS'ning statik IP'si beriladi.
- Domenlar: `ggpin.uz` (landing, web do‘kon, Mini App `/tg`), `api.ggpin.uz`, `admin.ggpin.uz`.
- Har servisning o‘z env'i; hamyon/Fragment sirlari faqat `worker`da, bank-feed sessiyasi va kaliti faqat `bankfeed`da.
- Migratsiya: deploy oldidan `prisma migrate deploy`.
- Monitoring: health endpointlar, worker heartbeat, Telegram ogohlantirishlar, kunlik DB backup.
