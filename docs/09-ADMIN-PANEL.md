# 09 — Admin panel

Alohida ilova: `apps/admin` (React + Vite), alohida subdomen (`admin.<domen>`), API: `/api/v1/admin/*`.
Tarmoq: panel ochiq internetdan ochiladi (VPN talab qilinmaydi, D-98); proxy admin nomida faqat SPA va admin API’ni
beradi. Shuning uchun har admin Telegram akkauntida ikki bosqichli tekshiruv (2FA) majburiy — ID `ADMIN_TELEGRAM_IDS` ga faqat shundan
keyin qo‘shiladi; shubhali kirish xabarida tartib — `deploy/vps/README-4.md` 16–17-qadamlar.
Interfeys tili — o‘zbekcha.

## Kirish va rollar

| Rol        | Kim                         | Huquqlar                                                                                                                                 |
| ---------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `OWNER`    | Ega                         | Hammasi: pul amallari, sozlamalar, adminlar, hamyon limitlari                                                                            |
| `OPERATOR` | Buyurtmalar bilan ishlovchi | Buyurtmalar (qayta urinish, tekshiruvni yakunlash), `ADMIN_OPERATOR_REFUND_MAX_TIYIN` gacha qaytarish, foydalanuvchini bloklash, support |
| `SUPPORT`  | Yordam xodimi               | Faqat ko‘rish (buyurtma, foydalanuvchi), izoh qoldirish                                                                                  |

- Kirish: `/login` → "Telegram orqali kirish" → bot `admin_<nonce>` → **faqat** `ADMIN_TELEGRAM_IDS`
  dagi va `AdminUser.isActive` bo‘lgan ID'ga kod keladi. Boshqalarga bot "havola eskirgan" deydi.
- Telegram ichidan: `/admin` buyrug‘i → Mini App sifatida panel (initData + allowlist). _Hali amalga oshirilmagan_ (2026-12-10):
  qo‘shilganda kirish alerti va login limitlari (docs/10 «Admin panel internetda») unga ham ulanadi.
- Sessiya: 4 soat mutlaq (K15, 2026-12-10; avval 8), 1 soat harakatsizlik; har so‘rovda allowlist qayta tekshiriladi.
  Sessiya kirishdagi User-Agent’ga bog‘langan (boshqasi → sessiya tugaydi + egalarga alert); boshqa tarmoqdan (/24, /48)
  foydalanilsa sessiya qoladi, egalarga va adminga xabar boradi.
- Panel internetdan ochiq (VPN yo‘q, 2026-12-10). Har muvaffaqiyatli kirish, bitta kodning 5 urinishi tugashi, admin
  qulflanishi (30 daqiqada 10 noto‘g‘ri kod → kirish oyna oxirigacha yopiladi) va kod kvotasi tugashi haqida egalarga xabar
  (outbox, bir hodisa — bir xabar). `start` tarmoq bo‘yicha (IPv4 /24 va IPv6 /48 — 10/daq, IPv6 /32 — 30/daq); ochiq login so‘rovlari jami 5000 ga yetsa eng eskilari bekor qilinadi (rad etilmaydi) va egalarga alert. Batafsil: docs/10.
- Ruxsatsiz → 404. Har bir o‘zgartiruvchi amal → `AuditLog` (kim, nima, oldin/keyin, sabab, IP).
- Pul amallari (qaytarish, balans tuzatish, qo‘lda "yetkazildi"): sabab majburiy; summa
  `ADMIN_CONFIRM_THRESHOLD_TIYIN` dan katta bo‘lsa — botga kelgan tasdiq kodi so‘raladi.

## Bo‘limlar

### 1. Dashboard

- KPI: bugungi/haftalik/oylik aylanma, buyurtmalar soni, yetkazish ulushi, o‘rtacha yetkazish vaqti,
  yalpi foyda (narx − tannarx), yangi foydalanuvchilar, to‘ldirishlar summasi.
- Grafiklar: aylanma va foyda dinamikasi, mahsulotlar bo‘yicha ulush, to‘lov usullari bo‘yicha ulush.
- **Foydalanuvchilar statistikasi** (shu davr tanlagichi bilan): jami foydalanuvchilar, davrdagi yangilar (oldingi teng
  davrga nisbatan o‘zgarish, %), davrda xarid qilganlar (DELIVERED), davrda hisobni to‘ldirganlar; o‘sish grafigi —
  jami (chiziq, o‘qi davr boshidagi jamidan boshlanadi) va kunlik yangilar (ustunlar), Toshkent kunlari. «Bugun» uchun
  grafik o‘rniga «7 kun / 30 kun»ni tanlash haqida izoh.
- **Ogohlantirishlar paneli:** NEEDS_REVIEW / HELD buyurtmalar, Fragment sessiyasi holati, hot wallet
  balansi va kunlik limit ishlatilishi, ta'minotchi balanslari, navbatlar holati, solishtirish farqlari.

### 2. Buyurtmalar

- Jadval: #raqam, sana, foydalanuvchi, mahsulot/SKU, qabul qiluvchi, narx, tannarx, foyda, holat, adapter.
  O‘yin buyurtmasida qabul qiluvchi — nik, o‘yinchi ID’si va bo‘lsa zonasi («Layla · ID 84512376 · Zone ID 0231»): ro‘yxatda, qidiruv
  natijasida va tekshiruv navbatida bir xil; tafsilotda ID va zona alohida qatorlarda (D-107 (4)).
- Filtrlar: holat, mahsulot, adapter, sana, summa, foydalanuvchi, qidiruv (#, username, txn hash).
- Tafsilot: holat timeline (`OrderEvent`), `FulfillmentAttempt`lar (so‘rov/javob sirlarsiz, TON tx havolasi
  tonviewer'ga), ledger yozuvlari, kotirovka va kurs snapshoti.
- Amallar (rolga qarab): **Qayta urinish** (faqat isbotlangan "yuborilmagan" holatda), **Yetkazildi deb
  belgilash** (isbot havolasi bilan), **Bajarilmadi + qaytarish**, **Bekor qilish** (PROCESSING'dan oldin),
  **Izoh**.
- "Tekshiruv navbati" — NEEDS_REVIEW va HELD uchun alohida ro‘yxat.

### 3. Foydalanuvchilar

- Ro‘yxat: ID, username, til, ro‘yxatdan o‘tgan sana, oxirgi faollik, balans, xaridlar soni/summasi,
  referallar, holat.
- Tafsilot: buyurtmalar, ledger, to‘lovlar, referal daraxti, keshbek, bonus kodlar.
- Amallar: bloklash/blokdan chiqarish, xaridni muzlatish/ochish, balansni tuzatish (OWNER, sabab bilan),
  sessiyalarni tugatish, botdan shaxsiy xabar.
- Blokdan chiqarish va muzlatishni ochish (faqat OWNER) — har doim botga kelgan tasdiq kodi bilan, kod shu foydalanuvchiga
  bog‘langan (K15 A-3). To‘liq telefon raqamini ochish (OWNER, OPERATOR) egalarga xabar beradi va audit’ga yoziladi —
  bir admin, bir foydalanuvchi, bir kun uchun bitta xabar (Redis vaqtincha ishlamasa, keyingi ochishda xabar qayta
  navbatga qo‘yiladi).

### 4. Katalog

- Kategoriyalar, mahsulotlar (uz/ru nomlar, tavsif, yordam matni, rasm, region, yetkazish turi,
  input sxema konstruktori, faol/nofaol, tartib), SKU'lar (label uz/ru, miqdor, ta'minotchi SKU,
  ustama %, min marja, qat’iy narx), mahsulot → adapter marshrutlari (ustuvorlik, yoqish/o‘chirish).
- Nofaol mahsulot faqat yoqilgan yo‘nalishi (route) bo‘lsa yoqiladi; aks holda panel «Avval yo‘nalishni yoqing» deydi (`ROUTE_REQUIRED`, D-107 (5)).
- Narx oldindan ko‘rish: joriy tannarx, kurs, ustama → yakuniy narx; formula narxi, pastki chegara (tannarx + mukofotlar + tarmoq to‘lovi + min marja)
  va narx manbai (qat’iy / formula) ham ko‘rinadi.
- Qat’iy narx (D-87, faqat OWNER): paketga butun so‘mdagi narx (1 so‘m..100 mln so‘m); bo‘sh — formula ishlaydi.
  Pastki chegaradan past narx ham saqlanadi, lekin panel ogohlantiradi va do‘kon bu paketni sotmaydi (katalogda narx yo‘q,
  kotirovka 503). O‘zgarish egalarga `adminAction` alerti bilan boradi. Qat’iy narxi bor paketning miqdori o‘zgarsa,
  dialog narxni yangi miqdor uchun qayta tasdiqlashni so‘raydi (yoki maydon bo‘shatiladi).
- Paket narxini o‘zgartirish (ustama, min marja yoki qat’iy narx saqlangan qiymatdan farq qilsa), qat’iy narxi yoki ta’minotchi
  SKU’si bor paketning miqdori yoki SKU’sini o‘zgartirish (SKU’ni o‘chirish ham; D-109) va har qanday yangi paket qo‘shish (formula paketi ham, K15 SA M-2) —
  botga kelgan tasdiq kodi bilan, kod aynan yuborilgan maydonlarga bog‘langan (yangi paketda — barcha maydonlarga), bot
  xabarida mahsulot va paket nomi, ustama foizda (K15 A-3). Nom, tartib, o‘sha narxni qayta yuborish, qat’iy narxi ham SKU’si ham
  yo‘q paketning miqdori va birinchi SKU’si — kodsiz. Ta’minotchi SKU’sining har o‘zgarishi (birinchisi ham) va SKU’si bor paketning
  miqdori egalarga `adminAction` alerti bilan boradi. SKU shakli faqat u o‘zgarganda tekshiriladi: eski shakldagi SKU’li paketning
  narxini o‘zgartirish va o‘chirish mumkin (D-109 (4)). Server baribir kod so‘rasa (sahifadagi paket eskirgan), dialog kod bosqichini
  ochadi.
- «Ustamani hammaga qo‘llash» (faqat OWNER): mahsulotning formula bilan narxlanadigan barcha paketlariga bitta ustama. Oyna
  eski → yangi ustamani paketlar soni bilan ko‘rsatadi («15% → 10%: 40 ta paket»), qat’iy narxli paketlar o‘zgarmasligini aytadi,
  «N ta paket narxi o‘zgarishini tasdiqlayman» belgisi, sabab va botga kelgan bitta kodni so‘raydi. Bitta audit qatori (har
  paketning oldingi va yangi ustamasi) va bitta `adminAction` alerti (mahsulot, yangi foiz, paketlar soni). Ustama 5 %
  (`PROMO_TOTAL_MAX_BPS`) dan past bo‘lsa, oyna mukofot va komissiyalar sababli zarar bo‘lishi mumkinligini va minimal marjasi 0 bo‘lgan
  o‘zgaradigan paketlar sonini aytadi (faqat ogohlantirish, saqlashga to‘sqinlik qilmaydi). Boshqa admin paketlarni shu orada o‘zgartirgan bo‘lsa hech narsa yozilmaydi:
  panel ro‘yxatni yangilaydi, belgi va kod qaytadan olinadi (`CATALOG_CHANGED`).
- Mahsulot rasmi (D-105, faqat OWNER): faylni yuklash — PNG, JPEG yoki WEBP (turi baytlaridan aniqlanadi, SVG yo‘q), ≤ 1 MiB,
  har tomoni ≤ 4096 px; kuniga (UTC) jami ≤ 200 ta yangi rasm va ≤ 200 MiB (`MEDIA_DAILY_LIMIT`). Yuklangan rasm forma qoralamasiga
  tushadi va do‘konda faqat «Saqlash» dan keyin ko‘rinadi; qo‘lda yo‘l yozish maydoni endi yo‘q.
- ~~Voucher ombori: import (CSV, shifrlanadi), qoldiq, holatlar.~~ Bu sxemada **qo‘llanmaydi** (D-115): kod buyurtma ID’siga bog‘lab shifrlanadi
  (AAD), buyurtmasiz qatorni baza qabul qilmaydi. Karta buyurtma uchun ta’minotchidan olinadi (`docs/06`). Ombor kerak bo‘lsa — alohida qaror va sxema.

### 5. Narx va sozlamalar

- Global: referal %, keshbek %, chegirma tier'lari, to‘ldirish min/max, narx toleransi, kurs manbalari.
- **Promo sozlamalari (10-bosqich, D-72 (10)):** `Setting` jadvalidagi `REFERRAL_BPS` (1%), `CASHBACK_BPS` (0,5%), `COIN_UNIT_TIYIN`
  (1 tanga = 100 so‘m), `REFERRAL_DAILY_CAP_TIYIN` (inviter’ga kuniga 100 000 so‘m). Faqat OWNER o‘zgartiradi, sabab majburiy, har
  o‘zgarish `AuditLog` ga (oldin/keyin). Chegaralar: referal ≤ 3%, keshbek ≤ 3%, referal + keshbek + eng katta faol tier ≤ 5%
  (`PromoSettingsSchema`, `withinPromoBudget` — `packages/shared/src/promo/promo-settings.ts`). Yangi qiymat keyingi yetkazishlarga
  amal qiladi; yetkazilgan buyurtmalarning mukofoti qayta hisoblanmaydi.
- **Chegirma tier’lari:** `bps` (< 100%), narxi tangada, bitta kodning eng katta chegirmasi (so‘m), amal qilish muddati (kun), faol/nofaol.
  Boshlang‘ich to‘rttasi: 0,2% / 15, 0,5% / 35, 1% / 70, 1,5% / 90 tanga; chegara 2 000 / 5 000 / 10 000 / 15 000 so‘m; 30 kun (D-72 (5)).
  Tier o‘zgarishi allaqachon sotilgan kodlarga ta’sir qilmaydi (kod `bps` va chegarani nusxa qilib oladi). OPERATOR va SUPPORT faqat ko‘radi.
- Kurslar tarixi (USDT/UZS, TON/USDT) va qo‘lda kurs (favqulodda holat).
- «Amaldagi kurslar»: har juftlikning kursi va yoshi; USDT/UZS va TON/USDT kartasida himoya ko‘rsatkichlari
  (`GET /admin/fx/guard`): 24 soatdagi eng past va eng yuqori kurs, amaldagi sakrash chegarasi, hozir qabul
  qilinadigan oraliq. OWNER tugmalari: «Kursni tasdiqlash» (`POST /admin/fx`) va TON kartasida «Chegarani
  o‘zgartirish» (`POST /admin/fx/jump-limit`, 5–30%; oshirish kod bilan; pasaytirish hozirgi kursni rad
  ettirsa, oldindan ogohlantiradi). OPERATOR faqat ko‘radi. `FX_MAX_JUMP_BPS` (10%) — qo‘lda kurs va dollar
  uchun, jonli TON chegarasi emas.

### 6. To‘lovlar

- Intentlar va to‘lovlar ro‘yxati, provayder, holat, summa; provayder javoblari (redakt qilingan).
- Solishtirish hisobotlari (kunlik), farqlar va ular bo‘yicha qaror.
- Provayderlarni yoqish/o‘chirish.

### 7. Yetkazish infratuzilmasi

- **Hot wallet:** manzil, TON/USDT balans, kunlik ishlatilgan limit, oxirgi tranzaksiyalar, limitlar (OWNER).
- **Fragment sessiyasi:** holat (ACTIVE/DEAD), oxirgi muvaffaqiyatli tekshiruv, "Sessiyani yangilash" oqimi.
- **Ta'minotchilar:** holat (health), balans, narx yangilangan vaqt, xato statistikasi.
- **Navbatlar:** BullMQ navbatlari holati (kutilayotgan, bajarilayotgan, xato), qayta ishga tushirish.

### 8. Marketing

Yozuvchi amallar faqat OWNER (sabab + `AuditLog`); OPERATOR va SUPPORT faqat ko‘radi (D-72 (12)). Ekranlar 10-bosqichda (API S9,
SPA S12).

- **Bonus kodlar** (D-72 (9)): yaratish — mukofot turi (hamyonga so‘m yoki tanga), qiymat, `maxUses` va muddat (ikkalasi majburiy),
  ichki nom (`label`), «faqat xarid qilganlarga» (so‘m beruvchi kodda standart yoqilgan). Kod tasodifiy (≥ 10 belgi) yoki qo‘lda
  tanlangan (vanity, ≥ 6 belgi); ochiq matni **faqat yaratilganda bir marta** ko‘rsatiladi, bazada HMAC xeshi. Ro‘yxatda: `hint`
  (oxirgi 2 belgi), nom, ishlatilgan / limit, muddat, faol/nofaol; o‘chirib qo‘yish (nofaol qilish). Statistika: faollashtirishlar soni
  va berilgan jami summa/tanga.
- **Rassilka** (D-72 (11), D-106; menyuda «Rassilka»): ro‘yxat (holat, progress, hisobot: yuborildi / xato / bloklangan; yuborilayotgani
  avtomatik yangilanadi), tuzish formasi — uz/ru matn (jonli belgi hisoblagichi: rasm bo‘lsa 1024, aks holda 4096), tugma (matn uz/ru
  - https havola), auditoriya (hammasi / til / oxirgi N kun faol / xarid qilganlar) va qabul qiluvchilar soni, ixtiyoriy rasm (yuklash
    yoki tanlash, ko‘rinishi bilan), Telegram’ga o‘xshash oldindan ko‘rish (faqat egasining tugmasi). **Majburiy** «O‘zimga test»,
    keyin «Yuborish» — tasdiqlash oynasida qabul qiluvchilar soni va bot orqali kelgan **kod** (ega qarori 2026-12-13, D-106);
    yuborilayotganini bekor qilish. Kuniga ≤ 2 ta, istalgan soatda (tinch soatlar yo‘q). Faqat OWNER yozadi; OPERATOR va SUPPORT ko‘radi. Yozuv UX’i — boshqa admin
    yozuvlari kabi (noma’lum natija / kalitni bekor qilish, ikki marta bosishdan himoya). Tafsilot — `docs/07-BOT.md` «Rassilka»,
    API — `docs/04` «Rassilka».
- **Bannerlar** (do‘kon katalogi ustidagi e’lonlar): ro‘yxat (`sortOrder` tartibida, faol/nofaol), qo‘shish, tahrirlash,
  o‘chirish. Har banner: uz/ru sarlavha va matn, ixtiyoriy rasm (`POST /admin/media`, D-105), ixtiyoriy tugma (uz/ru matn +
  ichki `/` yo‘l yoki `https://` havola — tashqi havola faqat brend domeniga, uning subdomenlariga yoki `t.me` ga; boshqa
  saytga havola qo‘yib bo‘lmaydi, panel buni maydon ostida aytadi), rang (tayyor ro‘yxatdan: `primary`, `premium`, `accent`, `soft`; erkin CSS yo‘q),
  belgi (`percent` «1%», `gift`, `star`, `crown`, `gamepad`, `zap`), tartib (`sortOrder`), yoqish/o‘chirish. Ko‘pi bilan 20 ta.
  Faqat OWNER yozadi; OPERATOR va SUPPORT ko‘radi. Saytda o‘zgarish ~2 daqiqagacha ko‘rinadi (HTTP kesh 1 daqiqa + sahifadagi kesh 1 daqiqa); faol banner bo‘lmasa saytda bannerlar
  qatori umuman ko‘rinmaydi (egasi qarori, 2026-12-14); faqat API xato bersa web ikki standart bannerini ko‘rsatadi.
  Migratsiya qo‘shgan «Premium sovg‘a» banneri doim faol: eski web uni Premium sotuvda bo‘lmaganda yashirardi, endi bunday
  avtomatik yashirish yo‘q — Premium sotilmayotgan bo‘lsa, egasi uni panelda o‘chirib qo‘yadi.
  API — `docs/04` «Bannerlar»; panel sahifasi — «Marketing → Bannerlar» (`/banners`): ro‘yxat, saytdagi ko‘rinishning
  jonli namunasi (uz/ru), qo‘shish/tahrirlash dialogi, yoqish/o‘chirib qo‘yish va o‘chirish. Panel har yozuvda sabab so‘raydi
  (API’da `reason` ixtiyoriy — `docs/04` «Bannerlar»). Tahrirlash oynasi ham, yoqish/o‘chirib qo‘yish ham bannerni
  avval `GET /admin/banners/:id` bilan yangidan o‘qiydi va butun body’ni shundan quradi (ro‘yxatdagi eski nusxa boshqa
  oynadagi yangi tahrirni bekor qilmasin, rasm yo‘qolmasin). O‘qish davomida tahrir oynasi «yuklanmoqda» deydi va saqlash
  tugmasi yo‘q; o‘qish xato bersa — «Qayta urinish», banner o‘chirilgan bo‘lsa — shu haqda yozadi va ro‘yxat yangilanadi.
  Havolasi hozirgi qoidaga mos kelmaydigan (eski) qator ro‘yxatda «havola qoidaga mos emas» deb belgilanadi; tahrir oynasi
  uni xato deb ko‘rsatadi va havola tuzatilmaguncha saqlamaydi.
- **Referal statistikasi:** top taklif qiluvchilar (taklif qilinganlar soni, net bonus), kunlik cheklovga yetganlar
  (`OrderReward.skipReason = DAILY_CAP`), shubhali faollik.
- Foydalanuvchi tafsilotida (3-bo‘lim) «Tangalar» (`CoinEntry` tarixi va balans) va «Kodlar» (chegirma kodlari, ishlatilgan bonus kodlar)
  tablari.

### 9. Audit log

- Barcha admin amallari: vaqt, admin, amal, obyekt, oldin/keyin, sabab, IP. Faqat o‘qish, eksport CSV.
- Har CSV eksporti egalarga xabar beradi (K15 A-3). Bank xabarining xom matnini ko‘rish (OWNER) ham audit’ga yoziladi va
  egalarga xabar boradi (bir admin, bir xabar, bir kun uchun bitta).

### 10. Adminlar (faqat OWNER)

- Admin qo‘shish (Telegram ID + rol), o‘chirish, faol sessiyalar.

## Ega CLI’si: backup’dan tiklashdan keyingi karantin

Admin panelda **yo‘q** (ataylab): faqat ega CLI’si (`apps/api/src/cli/ops-cli.ts`, SSH, D-46), `--reason` va `--operator` majburiy.
Prod’da CLI `ggpin_api` rolida ishlaydi (grants.sql: `FulfillmentAttempt` ga INSERT faqat `adapter = 'RESTORE_EVIDENCE'` qatori uchun, RLS).

```
order:quarantine-after-restore [--before <ISO, offset bilan>] --reason <matn> --operator <ism>
```

- **Qachon:** PITR yoki dump restore’dan keyin, **API va worker to‘xtatilgan holda** (yangi buyurtma ham, to‘lov ham yo‘q). API ishlashi shart
  bo‘lsa — `--before` (restore nuqtasi) ni o‘zingiz bering (buyruq API holatini tekshirmaydi, `--before` siz barcha ochiq buyurtmalar olinadi). Restore T nuqtaga qaytargan bo‘lsa, T dan keyin yetkazilgan buyurtma yana PAID / QUEUED / HELD /
  PROCESSING ko‘rinadi va worker uni ikkinchi marta to‘lashi mumkin.
- **Worker ishlab turgan bo‘lsa — rad (xavfsizlik auditi M-2):** buyruq avval Redis’dagi `worker:heartbeat` ni tekshiradi. Kalit bor —
  `WORKER_RUNNING` («avval worker’ni to‘xtating»; to‘g‘ri to‘xtaganda kalit darhol o‘chadi, qulaganda 30 s TTL bilan); kalitni o‘qib bo‘lmasa
  (Redis ishlamaydi yoki 3 s da javob yo‘q) — `WORKER_STATE_UNKNOWN`. Ikkalasi ham hech narsa o‘qilmasdan va so‘ralmasdan rad, override yo‘q.
  Tekshiruv tranzaksiyadan oldin yana bir bor qilinadi.
- **Nima qiladi:** barcha PAID, QUEUED, HELD va PROCESSING buyurtmalarni (`--before` berilsa — undan oldin yaratilganlarini) **bitta
  tranzaksiyada** `NEEDS_REVIEW` ga o‘tkazadi, sabab `RESTORE_QUARANTINE`; har biriga `OrderEvent` va `AuditLog(ORDER_RESTORE_QUARANTINE)`.
  Pul harakatlanmaydi. Avval ro‘yxat (`in scope: <id> #<raqam> <holat> <summa>`), `inScope`, `total`, `outsideScope` chiqadi.
- **`--before` dan keyingi ochiq buyurtmalar:** soni (`outsideScope`) ko‘rsatiladi; 0 dan ko‘p bo‘lsa, o‘sha sonni qayta yozib tasdiqlaysiz
  (bo‘lmasa `NOT_CONFIRMED`, hech narsa yozilmaydi). Ular karantinga olinmaydi va worker’da qoladi.
- **Tasdiq:** har doim ega kodi (summadan qat’i nazar): jami summa so‘mda qayta kiritiladi, so‘ng botdan kelgan bir martalik kod. Kod amal
  (`order:quarantine`), jami summa, `--before`, buyurtmalar soni, saralangan id’lar hash’i va `outsideScope` soniga bog‘langan; kod berilgandan keyin
  to‘plam o‘zgarsa — rad (`confirmAmountTiyin`, `OTP_MISMATCH` yoki qulf ostida `SCOPE_CHANGED`), hech narsa yozilmaydi, buyruq qayta yurgiziladi.
- **Hajm:** tranzaksiya limiti buyurtmalar soniga qarab beriladi (15 s + 60 ms × son); har so‘rov qisqa, API’ning `statement_timeout` (20 s)
  va `idle_in_transaction_session_timeout` (30 s) ichida.
- **Xabarlar (ega qarori 2026-12-04):** karantindagi buyurtma uchun mijozga ORDER_REVIEW (va ORDER_ACCEPTED) xabari, egaga `needsReview` alerti
  ketmaydi — kim navbatga qo‘ygan bo‘lsa ham (worker’ning qayta yuborishi, sweep’lari, replay): API renderer’i ularni yubormasdan yopadi.
  Buyurtma keyin `order:resolve` bilan DELIVERED yoki refund bo‘lganda odatdagi mijoz xabari va `reviewResolved` alerti ketadi.
- **Idempotent:** qayta yurgizilsa `inScope=0`, kod so‘ralmaydi, `applied=false quarantined=0`.
- **Natija:** `quarantined: <id> from <holat> audit <id>` qatorlari, `applied`, `quarantined` (son).
- **Keyin:** har buyurtma `order:show` bilan ko‘riladi. T dan keyin aslida yetkazilgan bo‘lsa — `order:deliver-after-restore` (pastda).
  Yetkazilmagan bo‘lsa — `order:resolve --failed` faqat **MANUAL** dalil, ega kodi va `--restore-checked` bayonoti bilan (xavfsizlik auditi
  M-1): «T dan keyingi hot wallet chiquvchi tranzaksiyalari va Fragment tarixi tekshirildi». Restore keyingi, to‘lagan urinishni o‘chirgan
  bo‘lishi mumkin, shuning uchun `TON_NOT_SENT` va boshqa avtomatik dalillar karantin buyurtmasi uchun rad etiladi (`QUARANTINE_NEEDS_MANUAL`;
  bayonotsiz — `RESTORE_CHECK_REQUIRED`, boshqa joyda — `NOT_APPLICABLE`). Bayonot kodning flag’iga (`restore-checked`) va AuditLog’ga
  (`after.acknowledgements`) yoziladi; DB ham shu talabni COMMIT’da tekshiradi. Karantindagi buyurtmani reconciler hal qilmaydi va uni
  ko‘rib chiqish sahifasiga ham olmaydi.
- Admin panelning oddiy yo‘llari va worker bu o‘tishni ishlata olmaydi (holat mashinasida faqat `restore_quarantine` aktori; DB guard; prod’da
  worker rollari karantin audit qatorini yoza olmaydi). Karantin sababini holat o‘zgarmasdan olib tashlash ham DB’da rad etiladi.

```
order:deliver-after-restore <orderId> (--ton-tx <hash> | --fragment-ref <ref>) --reason <matn> --operator <ism>
```

- **Faqat** karantindagi buyurtma (NEEDS_REVIEW, sabab `RESTORE_QUARANTINE`), T dan keyin aslida yetkazilgan. `order:resolve --delivered` bunda
  ishlamaydi: restore urinish qatorini o‘chirgan.
- **Dalil (majburiy, bittasi):** `--ton-tx` — Fragment’ga to‘lagan TON tranzaksiya hash’i (64 hex har qanday registrda yoki explorer’dagi
  base64/base64url; 64 kichik hex ga normallanadi); `--fragment-ref` — Fragment’dagi so‘rov havolasi (4–128 ta ko‘rinadigan belgi, bo‘shliqsiz;
  kanonik shakl — trim va kichik harf: Fragment formati harfga sezgirmi, hali aniq emas, shuning uchun faqat harf registri bilan farq qiladigan
  ikki havola bitta deb hisoblanadi va ikkinchisi rad etiladi). Hash bizning boshqa yozuvimizda bo‘lsa (transferning `txHash` i yoki
  `extMsgHash` i, `ton:hint`, `order:resolve` proof’idagi istalgan hash) yoki boshqa buyurtmani yetkazgan bo‘lsa — `EVIDENCE_USED`.
- **Tasdiq:** har doim ega kodi: buyurtma summasi qayta kiritiladi, kod amal `order:deliver-restored`, buyurtma va dalil kalitiga bog‘langan.
- **Nima qiladi (bitta tranzaksiya):** dalilni tasdiqlangan to‘lov yozuvi sifatida qayta tiklaydi — `FulfillmentAttempt` (adapter `RESTORE_EVIDENCE`,
  CONFIRMED; TonTransfer yasalmaydi), `AuditLog(ORDER_RESTORE_DELIVER)`, `OrderEvent`, holat DELIVERED. Xaridorning puli harakatlanmaydi va unga
  yetkazish xabari ketmaydi (ega qarori: u mahsulotni restore’dan oldin olgan). Yetkazish mukofotlari esa har qanday yetkazishdagidek beriladi
  (D-79): inviter’ga referal bonusi, xaridorga cashback tangalari (EARN) va inviter’ga `REFERRAL_BONUS` xabari. Xuddi shu dalil bilan qayta yurish
  hech narsa yozmaydi, faqat keshlarni o‘chirish va xabarni o‘sha id’lar bilan qaytaradi. Tafsilot: docs/03 migratsiya 15.
- **Rad etishlar:** `NOT_QUARANTINED`, `LIVE_PAYOUT` (uchib ketayotgan urinish yoki hal bo‘lmagan transfer — `order:resolve` / `ton:hint`),
  `EVIDENCE_USED`, `INVALID_EVIDENCE`, OTP xatolari. Xuddi shu dalil bilan qayta yurish — `applied=false`, kod so‘ralmaydi.
- **Natija:** `order`, `status`, `total`, `evidence`, so‘ng `applied`, `delivered`, `attempt`, `audit`.

## Xavfsizlik eslatmalari

- Admin API alohida guard va rate limit; CORS faqat admin domeni; cookie `SameSite=Strict`.
- Mnemonic, Fragment cookie'lari va boshqa sirlar admin panelda **hech qachon** ko‘rsatilmaydi va
  tahrirlanmaydi (faqat holat); ularni almashtirish — server orqali (devops).
- **Ta'minotchi API kalitlari (D-120, ega talabi 2026-12-18):** OWNER «Ta'minotchilar» sahifasida kalitni qo‘shadi,
  almashtiradi va o‘chiradi (`docs/04` «Ta’minotchi kalitlari»). Kalit faqat brauzerda worker’ning ochiq kalitiga muhrlanadi;
  panel uni hech qachon qaytarib ko‘rsatmaydi — faqat holat, manba (panel yoki fayl), worker tekshiruvi va worker hisoblagan
  oxirgi 4 belgi. Har amal — sabab, Telegram kodi, AuditLog va egaga alert. OPERATOR va SUPPORT bu sahifani ko‘rmaydi (404).
  `BUYPIN_MODE` (off/readonly/live) env’da qoladi.
