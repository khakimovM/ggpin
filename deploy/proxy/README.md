# Reverse proxy (Caddy) — P11-S3

> Qarorlar: D-13 (domenlar), D-73 (4) Caddy; admin panel ochiq (D-98, WireGuard faqat SSH uchun). Fayllar: `Caddyfile` (qoidalar), `Dockerfile` (non-root
> image), servis — `deploy/compose.prod.yml` dagi `proxy`. Bu yerda — egasi uchun tartib va tekshiruvlar.

## 1. Proxy nima qiladi

| Qoida                   | Qanday                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domenlar                | `SITE_DOMAIN` → web (faqat `GET`/`HEAD` `/media/<sha256>.<png                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | jpg | webp>`→ api`/api/v1/media/<fayl>`, katalog rasmlari D-105, §12), `www.`→`SITE_DOMAIN`ga 301,`API_DOMAIN`→ api,`ADMIN_DOMAIN` → admin (`/etc/ggpin/compose.env`)                                                                                                                                      |
| TLS                     | avtomatik (Let’s Encrypt, faqat `PROXY_ACME_CA` dagi CA), HTTP → HTTPS 308, HSTS `max-age=63072000; includeSubDomains` faqat upstream o‘zi yubormaganda (web’niki o‘zgarmaydi; preload yo‘q)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Log                     | so‘rovning `Cookie`, `Authorization`, `X-Pay-Token`, `X-Telegram-Bot-Api-Secret-Token` sarlavhalari va javobning `Set-Cookie` i yozilmaydi; `uri`, `Referer`, `Location`, `X-Middleware-Rewrite` dan `t` parametri o‘chiriladi (docs/05 runbook 9). Caddy’ning xato log’lari va hech bir saytga mos kelmagan so‘rovlar (`log default`, masalan `Host: API.GGPIN.UZ`) ham xuddi shu filtrdan o‘tadi                                                                                                                                                                                                                                                                                                                                     |
| Readiness               | `/api/v1/health/*` tashqaridan yopiq (404), faqat `/api/v1/health/live` ochiq                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Telegram webhook        | `/api/v1/telegram/webhook` faqat `149.154.160.0/20` va `91.108.4.0/22` dan; secret token tekshiruvi API’da qoladi                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Admin                   | ochiq internetdan (VPN shart emas, D-98), lekin faqat kerakli yo‘llar: `admin` nomida SPA, `/api/v1/admin`, `/api/v1/admin/*`, `/api/v1/health/live` va `/api/v1/media/<sha256>.<png                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | jpg | webp>`(panel rasm ko‘rinishi) → api; boshqa har`/api` yo‘li (boshqa harf registri, dot-segment ham) — 404. Yo‘l ikki marta tekshiriladi: tozalangan va tozalanmagan (decode qilingan) shaklda. Kirish himoyasi API’da: Telegram 2FA, allowlist, login alerti, rate limit (`../vps/README-4.md`) (§6) |
| Admin API ochiq nomda   | `api` nomida `/api[/vN]/` dan keyingi segmenti `admin` bilan **boshlanadigan** har yo‘l 404 (terminator yo‘q: xavfsizlik API `%3F`/`%23`/`%00` ni qanday ochishiga bog‘liq emas; ochiq route’larda bunday birinchi segment yo‘q). Ikki marta tekshiriladi: to‘liq decode qilingan, tozalangan yo‘lda (`//` birlashgan, `/./`, `/../` yechilgan) va to‘liq decode qilingan, tozalanmagan yo‘lda — Caddy shuni tekshiradi, Fastify esa uning qism-to‘plamini ochadi (`/api/v1/admin/../catalog` Fastify’da admin route’iga tushadi). Ikkalasida ham katta-kichik harf farqsiz. Id’si `admin…` bilan boshlanadigan ochiq yo‘llar (`/api/v1/orders/adminq3…`, nonce `ADMIN…`) upstream’ga o‘tadi. Regressiya: `admin-prefix-test.sh` (§10) |
| Dot-segment             | `api` nomida `.` yoki `..` segmentli yo‘l (`%2e` ham) — 404, admin tekshiruviga qo‘shimcha (SA F-4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `X-Forwarded-For`       | mijozdan kelgani e’tiborsiz (`trusted_proxies` yo‘q); API faqat proxy’ning edge manzilidan kelgan XFF ga ishonadi (`TRUST_PROXY`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Limit va timeout’lar    | body: web/api va admin API 1 MB (faqat rasm yuklash `POST /api/v1/admin/media` — 2 MB), admin SPA 64 KB; sarlavha 16 KB; `read_header` 10s, `read_body` 30s, `write` 60s, `idle` 2m; upstream: ulanish 5s, javob sarlavhasi 60s                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Xavfsizlik sarlavhalari | proxy faqat HSTS qo‘shadi (upstream yubormagan bo‘lsa) va `Server` ni olib tashlaydi, Caddy’ning o‘z xato javoblarida ham (502/504/413, `handle_errors`; status kodi o‘zgarmaydi). Istisno: :80 dagi avtomatik 308 da `Server: Caddy` qoladi (§3a). CSP va boshqalarni web, api, admin **o‘zi** yuboradi — proxy ularni takrorlamaydi va kuchsizlantirmaydi (admin CSP: S3 testida bir xil md5)                                                                                                                                                                                                                                                                                                                                        |

Rate limit proxy’da yo‘q (standart Caddy’da yo‘q, plagin — yangi bog‘liqlik): anonim `start` limiti API’da (D-73 (4)).

## 2. Non-root (SA N-10)

Proxy uid **65532** da, **hech qanday capability’siz** (`cap_drop: ALL`, `cap_add` yo‘q). 80/443 ni konteynerning o‘z tarmoq namespace’idagi
`net.ipv4.ip_unprivileged_port_start=0` sysctl’i beradi. Upstream image’dagi `/usr/bin/caddy` da fayl capability bor
(`cap_net_bind_service=ep`): `cap_drop: ALL` bilan bunday binar **ishga tushmaydi** (`exec /usr/bin/caddy: operation not permitted`, S3 testida
root bilan ham). Shuning uchun `Dockerfile` uni `setcap -r` bilan olib tashlaydi, `/data` va `/config` ni 65532 ga beradi. Yangi `caddy_data`
volume shu egalikni image’dan oladi. Root davrida yaratilgan eski volume bo‘lsa (production’da hali yo‘q), uni bir marta
`sudo chown -R 65532:65532 "$(sudo docker volume inspect -f '{{.Mountpoint}}' ggpin_caddy_data)"` bilan o‘tkazish kerak.

Image app image’lari bilan bir xil yo‘l bilan yig‘iladi va registry’ga digest bilan qo‘yiladi (D-73 (5); CI image pipeline’i — S14):
`docker build -t <registry>/ggpin-proxy deploy/proxy`. `compose.env` da `PROXY_IMAGE=...@sha256:...` (preflight tekshiradi).

## 3. HTTP/3 — o‘chiq

443/udp publish qilinmaydi, Caddy’da `protocols h1 h2` (Alt-Svc yo‘q). Sabablar: (1) Docker publish qilgan port ufw’ni chetlab o‘tadi — har
qo‘shimcha port qo‘shimcha ochiq sirt; (2) QUIC (quic-go) — alohida, DoS advisory’lari ko‘p bo‘lgan stek; (3) bizning trafik — kichik JSON va
sahifalar, HTTP/2 yetarli. Shu sababli ufw va panel firewall’ida 443/udp **yo‘q**, preflight 443/udp ALLOW qoidasini FAIL qiladi. Yoqish
kerak bo‘lsa — alohida qaror: compose’ga `443:443/udp`, Caddyfile’ga `h3`, ufw/panel/preflight’ga 443/udp.

## 3a. :80 dagi 308 va `Server` sarlavhasi

HTTP → HTTPS yo‘naltirishni Caddy’ning avtomatik HTTPS’i qiladi; u saytlarimiz route’laridan tashqarida, shuning uchun `header -Server`
unga yetmaydi (javobda `Server: Caddy`, body va HSTS yo‘q; HTTP orqali kelgan HSTS’ni brauzer baribir e’tiborsiz qoldiradi). Uni olib
tashlash uchun avtomatik yo‘naltirish o‘rniga o‘z `http://` saytlarimizni yozish kerak, lekin :80 da ACME HTTP-01 sertifikat
yangilanishi ham ishlaydi va uni lokal sinab bo‘lmaydi (haqiqiy ACME yo‘q). Foyda kichik (Caddy ekanini boshqa belgilardan ham bilish
mumkin), xavf (sertifikat yangilanmay qolishi) katta — avtomatik 308 qoldirildi.

## 4. DNS (ega, birinchi `up` dan oldin)

1. **A** yozuvlari VPS’ning IPv4 manziliga: `ggpin.uz`, `www.ggpin.uz`, `api.ggpin.uz`, `admin.ggpin.uz`. Admin uchun ham ochiq A yozuvi
   kerak — panel shu orqali ochiladi, sertifikat shu orqali olinadi va yangilanadi.
2. **AAAA yozuvi qo‘yilmaydi.** Proxy faqat IPv4’da publish qilingan (`PROXY_BIND_ADDR=0.0.0.0`). IPv6 ochilsa, Docker uni userland-proxy
   orqali uzatadi va mijoz manzili yo‘qoladi (hamma IPv6 mijozlar bitta rate-limit chelagiga tushadi). IPv6 — alohida qaror.
3. **CAA** (tavsiya): `ggpin.uz. CAA 0 issue "letsencrypt.org"` va `ggpin.uz. CAA 0 issuewild ";"`. Faqat Let’s Encrypt sertifikat bera oladi.
4. TTL avval kichik (300), hammasi ishlagach kattalashtiriladi.

## 5. Birinchi ishga tushirish: avval staging ACME

```bash
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"   # fayllar: compose.env dagi COMPOSE_FILE
# /etc/ggpin/compose.env: PROXY_TLS=<ega e-mail>, PROXY_ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory
$C up -d
$C logs proxy | grep -E '"certificate obtained successfully"|"error"' | head
sudo bash /opt/ggpin/vps/preflight.sh --allow-staging # faqat shu bosqichda: staging CA — WARN; bayroqsiz — FAIL
# staging sertifikatlari olindi -> PROXY_ACME_CA qatorini o‘chiring (default = production), staging sertifikatlarni tashlang:
$C stop proxy && sudo docker run --rm -v ggpin_caddy_data:/data --entrypoint sh <PROXY_IMAGE> -c 'rm -rf /data/caddy/certificates/acme-staging*'
$C up -d proxy
sudo bash /opt/ggpin/vps/preflight.sh                 # bayroqsiz: PROXY_TLS e-mail va staging yo‘q, aks holda FAIL
```

Staging bilan boshlash Let’s Encrypt’ning production limitlariga (bir domenga haftasiga 5 ta takror sertifikat) tushib qolmaslik uchun.
`admin off` — Caddy’ning admin API’si yo‘q, shuning uchun Caddyfile o‘zgarsa `$C up -d --force-recreate proxy` (bir necha soniya uzilish).

## 6. Admin’ga kirish (ochiq, VPN’siz — D-98)

Admin vhost istalgan manzildan ochiladi (kompyuter, telefon; WireGuard faqat SSH uchun). Proxy faqat **nimaga** ruxsat berishini cheklaydi:
SPA, `/api/v1/admin`, `/api/v1/admin/*`, `/api/v1/health/live` va `/api/v1/media/<sha256>.<png|jpg|webp>`; boshqa har `/api` yo‘li — 404 (katta harf `/API/...`, `..`/`%2e`
segmentlari ham: yo‘l tozalangan va tozalanmagan shaklda tekshiriladi). Kirish himoyasi API va odamlarda: Telegram 2FA (majburiy),
`ADMIN_TELEGRAM_IDS` + `AdminUser`, login alerti va rate limit, qisqa sessiya — [../vps/README-4.md](../vps/README-4.md) 15–17-qadamlar.
SPA admin API’ni **o‘z origin’ida** chaqiradi: `https://admin.ggpin.uz/api/v1/admin/...` → proxy → `api:5000`. API va audit log’dagi
`ip` — mijozning ochiq IP’si (Caddy `X-Forwarded-For` ga TCP manbani yozadi, mijoz yuborgani tashlanadi). Yig‘ish va sozlash bir-biriga
mos bo‘lishi shart:

- admin image: `--build-arg VITE_API_URL=https://admin.ggpin.uz/api/v1` (`apps/admin/Dockerfile`);
- `compose.env`: `ADMIN_API_ORIGIN=https://admin.ggpin.uz` (admin CSP `connect-src`);
- `api.env`: `ADMIN_URL=https://admin.ggpin.uz` (API’ning admin Origin tekshiruvi).

`admin.ggpin.uz` ochiq DNS orqali VPS’ning ochiq IP’siga boradi (§4). Kompyuterning `hosts` faylida `10.66.0.1 admin.ggpin.uz` qatori
qolgan bo‘lsa — o‘chiring (aks holda VPN o‘chiq paytda panel ochilmaydi). WireGuard peer qo‘shish/olish Caddyfile’ga ta’sir qilmaydi.

Tekshiruv: VPN o‘chiq telefon va kompyuterdan `https://admin.ggpin.uz` ochiladi, login ishlaydi; `https://admin.ggpin.uz/api/v1/orders` — 404.
Regressiya (lokal kompyuterda, Docker, lokal image’lar): `bash deploy/proxy/admin-public-test.sh` — har mijoz manzilidan SPA, admin API
(login yo‘llari ham) va liveness o‘tadi, API’ga `X-Forwarded-For` = mijoz manzili (soxtasi tashlanadi); boshqa `/api` yo‘llari 404; body
limitlari (admin API 1 MB, SPA 64 KB) — 413. Kutilgan `SUMMARY fail=0`. Rasm yo‘llari va yuklash limiti — `media-route-test.sh` (§12).

## 7. VPS’dagi tekshiruvlar (S3 dan keyin, tashqi kompyuterdan)

```bash
curl -sI https://ggpin.uz | grep -iE '^(HTTP|strict-transport)'          # 200, HSTS
curl -sI https://www.ggpin.uz | grep -iE '^(HTTP|location)'              # 301 -> https://ggpin.uz/
curl -sI http://api.ggpin.uz/x | grep -iE '^(HTTP|location)'             # 308 -> https://api.ggpin.uz/x
curl -s -o /dev/null -w '%{http_code}\n' https://api.ggpin.uz/api/v1/health/live    # 200
curl -s -o /dev/null -w '%{http_code}\n' https://api.ggpin.uz/api/v1/health/ready   # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://api.ggpin.uz/api/v1/telegram/webhook   # 404
curl -s -o /dev/null -w '%{http_code}\n' https://admin.ggpin.uz/         # 200 (SPA, VPN’siz)
curl -s -o /dev/null -w '%{http_code}\n' https://admin.ggpin.uz/api/v1/health/live   # 200
curl -s -o /dev/null -w '%{http_code}\n' https://admin.ggpin.uz/api/v1/orders        # 404 (admin nomida faqat admin API)
curl -s -o /dev/null -w '%{http_code}\n' https://admin.ggpin.uz/api/v1/health/ready  # 404
curl -s -o /dev/null -w '%{http_code}\n' https://api.ggpin.uz/api/v1/admin/auth/me   # 404 (admin API ochiq nomda yo‘q)
curl -s -o /dev/null -w '%{http_code}\n' --path-as-is 'https://api.ggpin.uz/api/v1/x/../%61dmin/auth/me'   # 404
curl -sI https://api.ggpin.uz/api/v1/health/live | grep -ciE '^strict-transport-security'   # 1 (bitta sarlavha)
sudo docker inspect -f 'user={{.Config.User}} capadd={{.HostConfig.CapAdd}} sysctls={{json .HostConfig.Sysctls}}' ggpin-proxy-1
# Log redaksiyasi (VPS’da, tekshiruv so‘rovlaridan keyin): hammasi 0 bo‘lishi kerak
$C logs proxy | grep -c -E '"(Cookie|Authorization|X-Pay-Token|X-Telegram-Bot-Api-Secret-Token|Set-Cookie)"|[?&]t='
```

Docker DNAT’dan keyin ham manba IP saqlanishini tasdiqlash. Oxirgi admin so‘rovida `remote_ip` — so‘rov yuborgan kompyuterning ochiq
IP’si bo‘lishi shart; `172.x` chiqsa — userland-proxy yoki NAT manbani almashtirgan: API’ning admin rate limiti va login alerti hamma
mijozni bitta manzil deb ko‘radi (to‘xtang, launch’dan oldin tuzatiladi):

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://admin.ggpin.uz/api/v1/health/live   # 200
$C logs --since 2m proxy | grep '"host":"admin.ggpin.uz"' | tail -n 1 | grep -o '"remote_ip":"[^"]*"'   # kompyuterning ochiq IP’si
sudo iptables -t nat -S DOCKER | grep -- '--dport 443'      # DNAT qoidasi: manzil o‘zgaradi, manba emas
```

Webhook yetib kelishi: `setWebhook` dan keyin bot’ga xabar yozing; muammo bo‘lsa Bot API `getWebhookInfo` dagi `last_error_message`.

## 8. Telegram IP oraliqlari o‘zgarsa

Manba: <https://core.telegram.org/bots/webhooks> («149.154.160.0/20 and 91.108.4.0/22»). Telegram o‘zgartirsa, webhook 404 oladi va bot jim
bo‘ladi (`getWebhookInfo` da xato, buyurtma va to‘lovlar ishlayveradi). Caddyfile’dagi `@webhook_foreign` ga yangi oraliqni qo‘shib,
proxy qayta yaratiladi. Oraliqni olib tashlash (cheklovni o‘chirish) — vaqtinchalik ham bo‘lsa, faqat ega qarori bilan: secret token
himoyasi qoladi.

## 9. Ochiq savollar va keyingi ishlar

- **Admin ochiq internetda (D-98):** 2026-12-09 dagi WireGuard DNS (unbound) va telefon peer’lari bekor qilindi (§6).
  Proxy’da rate limit yo‘q (standart Caddy’da modul yo‘q, plagin — yangi bog‘liqlik): admin login limiti va alerti API’da.
- **SSR rate limit (SA N-7):** web’ning server tomonidagi so‘rovlari proxy’dan o‘tmaydi, `api:5000` ga to‘g‘ridan-to‘g‘ri boradi — API hammasini
  web konteynerining bitta manzili bilan sanaydi. Proxy darajasida hal bo‘lmaydi (p11-plan’ga taklif yozilgan).
- **Admin CSP (M-1/F18):** haqiqiy p9 bundle bilan qayta tekshiriladi; proxy CSP qo‘shmaydi.
- **Bitta origin va API’ning admin tekshiruvi (S3-1, p9 bilan birga hal qilinadi):** brauzer bir origin’dagi `GET` so‘rovida `Origin`
  sarlavhasini yubormaydi, faqat `Sec-Fetch-Site: same-origin`. Hozirgi `AdminCsrfGuard` (p9, S2-5 qoidasi) bunday so‘rovni 404 qiladi,
  ya’ni admin SPA’ning o‘qish so‘rovlari ishlamaydi. Launch’dan oldin p9 tomonida o‘zgarishi kerak (backend + security-auditor qarori).

## 10. Admin-prefix va dot-segment regressiya testi

`admin-prefix-test.sh` haqiqiy `Caddyfile` ni `api` nomli echo upstream oldiga qo‘yadi (ichki tarmoq, faqat lokal image’lar,
`--pull never`) va ochiq API nomida yo‘llarni sinaydi: ochiq route’lar (id’si `admin…`/`ADMIN…` bilan boshlanadiganlari ham)
upstream’ga o‘tadi; admin prefiksi va uning har aylanma shakli (katta-kichik harf, `//`, `%61dmin`, `%2F`, `;`, `%3F`, `%23`, `%00`,
`/api/admin`, `/api/v2/admin`) va har dot-segment (`/./`, `/../`, `%2e`) — proxy 404. Caddyfile’ning shu qoidalari o‘zgarsa,
ishga tushiriladi (Docker kerak; Windows’da Git Bash):

```bash
bash deploy/proxy/admin-prefix-test.sh                 # repo'dagi Caddyfile; kutilgan: SUMMARY fail=0, exit 0
bash deploy/proxy/admin-prefix-test.sh /yo'l/Caddyfile # boshqa nusxani solishtirish uchun
```

API tomoni (qaysi yo‘llar admin route’iga yetadi) `apps/api/src/common/http/__tests__/router-options.spec.ts` da qotirilgan:
router opsiyalari o‘zgarsa, shu test va bu skriptdagi holatlar birga qayta ko‘riladi.

## 11. Telegram webhook (P11-S7)

**Yo‘l (koddan):** `POST /api/v1/telegram/webhook` — global prefiks `api` + URI versiya `1` (`app.setup.ts`, `api-path.ts`) +
`@Controller('telegram')` `@Post('webhook')` (`telegram-webhook.controller.ts`). `api.env`: `TELEGRAM_BOT_MODE=webhook`
(production’da boshqasi boot’da rad), `TELEGRAM_WEBHOOK_URL=https://api.ggpin.uz/api/v1/telegram/webhook` (port 443),
`TELEGRAM_WEBHOOK_SECRET` — 32–256 ta `A-Za-z0-9_-` (masalan `openssl rand -hex 32`), faqat `api.env` da.

**Himoya ikki qavat:** (1) API `X-Telegram-Bot-Api-Secret-Token` ni doimiy vaqtda solishtiradi; har xato (yo‘q, bo‘sh, prefiks,
ortiqcha belgi, boshqa harf, ikki marta yuborilgan sarlavha) — 404, update ishlanmaydi (`telegram-webhook-secret.spec.ts`,
`telegram-webhook.e2e-spec.ts`); (2) proxy faqat `149.154.160.0/20` va `91.108.4.0/22` dan o‘tkazadi (§8). Sarlavha log’ga yozilmaydi.

**Restart:** har boot’da `setWebhook` bir marta (bir xil URL va secret, `drop_pending_updates` yo‘q), jarayon davomida qayta
chaqirilmaydi; to‘xtashda `deleteWebhook`/`close` yo‘q, kutilayotgan update’lar yo‘qolmaydi (`bot-lifecycle-restart.spec.ts`).
Secret almashtirish = `api.env` ni o‘zgartirib api’ni qayta yaratish.

**Regressiya testi:** `bash deploy/proxy/webhook-ip-test.sh` — haqiqiy Caddyfile; mijozlar Telegram oraliqlari (va qo‘shni
oraliqlar) subnetlarida: Telegram IP → upstream (secret sarlavhasi o‘zgarmay yetadi), boshqa IP → har yozilish shaklida
(`%77ebhook`, `//`, katta harf, oxirgi `/`, `?x`) proxy 404, log’da secret yo‘q. Kutilgan: `SUMMARY fail=0`.

**Deploydan keyin:** `deploy/deploy.sh` smoke’i `getWebhookInfo` ni api konteyneri ichida chaqiradi (token host’ga chiqmaydi):
`url_match=true`, yangi API ko‘tarilgandan beri `last_error` yo‘q, `pending_update_count` (`deploy/RELEASE.md`).

### BotFather (ega bajaradi, production bot)

1. `/mybots` → bot → **Bot Settings → Configure Mini App → Enable Mini App**, URL: `https://ggpin.uz/tg`.
2. **Bot Settings → Menu Button**: URL `https://ggpin.uz/tg`, qisqa matn (masalan «Do‘kon»). API ham boot’da menyu tugmasini
   `setChatMenuButton` bilan qo‘yadi; BotFather’dagisi zaxira.
3. **Edit Bot → Edit Description** va **Edit About**: asosiy matn o‘zbekcha, so‘ng BotFather til tanlovida **ru** uchun ruscha.
   Buyruqlar ro‘yxatini API o‘zi `setMyCommands` bilan uz/ru qo‘yadi — BotFather’da qo‘lda kiritmang.
4. **Edit Botpic** — brend rasmi.
5. Webhook’ni BotFather emas, API qo‘yadi. Token faqat `api.env` da; `/revoke` bo‘lsa — yangi token `api.env` ga, api qayta yaratiladi.
6. **Staging:** alohida test bot (`/newbot`), o‘z tokeni va secret’i, Mini App URL — staging domeni. Production tokeni staging yoki
   dev’da hech qachon ishlatilmaydi (polling webhook’ni o‘chirib yuborardi — API buni rad etadi).

## 12. Katalog rasmlari (D-105)

- **Sayt nomi:** faqat `GET`/`HEAD` `/media/<64 ta kichik hex>.<png|jpg|webp>` api’ga boradi, yo‘l `/api/v1/media/<fayl>` ga
  o‘zgartiriladi (`Product.imageUrl` shu sayt yo‘lini saqlaydi, do‘kon CSP’si `img-src 'self'` yetadi). Yo‘l tozalangan va
  tozalanmagan (decode qilingan) shaklda tekshiriladi. Boshqa metod (`POST`...), kengaytma (`.svg`, `.jpeg`), katta harf,
  `..`/`%2e%2e` segmentlari — web’ga (uning 404 i). Kodlangan belgi aynan shu shaklga decode bo‘lsa (`...%2epng`) — o‘sha rasm, api
  decode qilingan kanonik yo‘lni oladi.
- **Admin nomi:** `/api/v1/media/<xuddi shu shakl>` → api (panelda yuklangan rasm ko‘rinishi); boshqa har `/api/v1/media/...` — proxy 404.
- **Body limiti:** `POST /api/v1/admin/media` — 2 MB (1 MiB rasm base64 da ≈ 1,4 MB JSON; API o‘zi shu yo‘lga 1,5 MiB, qolganiga
  1 MiB beradi); boshqa har admin API yo‘li — 1 MB.

Regressiya (lokal kompyuterda, Docker, lokal image’lar): `bash deploy/proxy/media-route-test.sh` — kutilgan `SUMMARY fail=0`.
