# WireGuard DNS va telefondan admin — runbook, 4-qism (11-bosqich)

> 1-qism: [README.md](README.md) (0–6), 2-qism: [README-2.md](README-2.md) (7–14), DB rollari: [README-3.md](README-3.md).
> Bu qism: 15–18-qadamlar. Kim bajaradi: **ega** (sherik bilan). Qarorlar: D-73 (10) — SSH va admin faqat WireGuard orqali;
> ega qarori 2026-12-09 — admin panel **telefondan ham** ochiladi, faqat VPN orqali qoladi.
> Fayllar: `preflight-dns.sh` (preflight bo‘limi), `preflight-dns-test.sh` va `../proxy/admin-vpn-test.sh` (regressiya testlari).

---

## 15. Nima va nega

Kompyuter `admin.ggpin.uz` ni `hosts` fayli orqali `10.66.0.1` ga yuboradi (`../proxy/README.md` §6). Telefonda `hosts` yo‘q. Yechim —
VPS’da **faqat WireGuard manzilida** (`10.66.0.1:53`, udp+tcp) ishlaydigan kichik DNS:

- `admin.ggpin.uz` → `10.66.0.1` (faqat A yozuvi; AAAA **bo‘sh** — telefon IPv6 orqali ochiq IP’ga ketib qolmaydi);
- qolgan barcha nomlar xostning o‘z resolver’iga (systemd-resolved, `127.0.0.53`) uzatiladi. **Uzatish shart:** telefon ilovasida
  `DNS = 10.66.0.1` bo‘lsa, VPN yoqilgan paytda telefon **hamma** nomni shu serverdan so‘raydi. Faqat admin nomiga javob bersa, VPN
  yoniq turganda boshqa hech bir sayt va ilova ishlamaydi.

**Nega unbound (dnsmasq emas), Ubuntu 24.04 paketi (konteyner emas):**

1. `ip-freebind` — yuklanishda `wg0` unbound’dan keyin ko‘tarilsa ham `10.66.0.1` ga bog‘lanadi (sshd’dagi SA I-1 muammosi takrorlanmaydi).
2. `local-zone ... static` — AAAA javobi aniq bo‘sh, boshqa turlar ham yuqoriga ketmaydi.
3. `access-control` — standart bo‘yicha begona manzilga `REFUSED`; faqat `10.66.0.0/24` ruxsat.
4. DHCP/TFTP kodi yo‘q. Konteyner emas: DNS xostning `wg0` interfeysiga bog‘liq, Docker publish qilgan port esa ufw’ni chetlab o‘tadi.
5. npm bog‘liqligi yo‘q, image yo‘q — `unattended-upgrades` xavfsizlik yangilanishlarini o‘zi qo‘yadi.

**DNSSEC tekshiruvi unbound’da o‘chiq** (`module-config: "iterator"`): javobni systemd-resolved beradi; unbound validatsiyasi u bilan
mos kelmasa, VPN yoniq telefonda nomlar `SERVFAIL` bo‘lib qolishi mumkin. Admin nomining to‘g‘riligini lokal yozuv va TLS sertifikati
kafolatlaydi; boshqa nomlar uchun telefon odatdagi (operator) resolver’idagidek himoyada.

**Split tunnel:** telefonda ham `AllowedIPs = 10.66.0.1/32` (kompyuterdagidek, 4-qadam). Tunnelga faqat serverga boradigan trafik
(DNS so‘rovlari va admin) kiradi; telefonning boshqa trafigi VPS orqali o‘tmaydi. `/24` kerak emas: peer’lar bir-biriga ulanmaydi
(ufw `deny routed`). **Kamchilik:** VPN yoniq paytda telefonning barcha DNS so‘rovlari VPS orqali o‘tadi (biroz kechikish; unbound
so‘rovlarni log’ga yozmaydi). Shuning uchun telefonda VPN’ni **faqat admin kerak bo‘lganda** yoqing.

**Manzillar** (har manzil — bitta qurilmaning bitta kaliti; AuditLog’dagi `ip` qurilmani va uning egasini ko‘rsatadi):

| Manzil      | Qurilma             | Caddyfile `@not_vpn` |
| ----------- | ------------------- | -------------------- |
| `10.66.0.1` | server (`wg0`, DNS) | yo‘q (hech qachon)   |
| `10.66.0.2` | ega kompyuteri      | bor                  |
| `10.66.0.3` | sherik kompyuteri   | bor                  |
| `10.66.0.4` | ega telefoni        | bor                  |
| `10.66.0.5` | sherik telefoni     | bor                  |

Caddyfile’dagi manzil peer qo‘shilmagan bo‘lsa ham xavfsiz: WireGuard `10.66.0.4` manbali paketni faqat `AllowedIPs` ida shu manzil
bor peer’dan (uning kaliti bilan) qabul qiladi.

---

## 16. unbound o‘rnatish (VPS, 4- va 6-qadamlardan keyin, README-2 11-qadamdagi preflight’dan OLDIN)

**Tartib muhim:** preflight (README-2 11-qadam) va `deploy.sh` ning preflight qadami endi unbound’siz xostda **FAIL** beradi —
shu qadam ulardan oldin bajariladi.

```bash
sudo wg show wg0 | head -n 3                       # wg0 ishlayapti (4-qadam)
# Ubuntu’ning unbound-resolvconf.service xizmati unbound’ni XOSTNING resolver’i qilib ro‘yxatga oladi — o‘rnatishdan oldin bloklanadi
sudo systemctl mask unbound-resolvconf.service
sudo apt-get update && sudo apt-get install -y unbound bind9-dnsutils
sudo tee /etc/unbound/unbound.conf.d/ggpin-wg.conf >/dev/null <<'EOF'
# ggpin: the admin name inside WireGuard only (deploy/vps/README-4.md). Listens on 10.66.0.1:53 only.
server:
    interface: 10.66.0.1
    port: 53
    ip-freebind: yes
    do-ip6: no
    access-control: 10.66.0.0/24 allow
    hide-identity: yes
    hide-version: yes
    # The phones' queries are their browsing history: never logged.
    verbosity: 1
    log-queries: no
    log-replies: no
    # DNS rebinding: forwarded public names may not answer private addresses (local-data is exempt).
    private-address: 10.0.0.0/8
    private-address: 172.16.0.0/12
    private-address: 192.168.0.0/16
    private-address: 169.254.0.0/16
    private-address: fd00::/8
    private-address: fe80::/10
    private-address: ::ffff:0:0/96
    module-config: "iterator"
    do-not-query-localhost: no
    local-zone: "admin.ggpin.uz." static
    local-data: "admin.ggpin.uz. 300 IN A 10.66.0.1"

forward-zone:
    name: "."
    forward-addr: 127.0.0.53
EOF
sudo chmod 0644 /etc/unbound/unbound.conf.d/ggpin-wg.conf
sudo unbound-checkconf                             # "no errors"
sudo unbound-checkconf -o interface                # faqat: 10.66.0.1
sudo unbound-checkconf -o log-queries              # no
systemctl is-enabled unbound-resolvconf.service    # masked
sudo systemctl enable unbound && sudo systemctl restart unbound
```

**ufw** (faqat `wg0`; Hostinger panel firewall’ida 53 **ochilmaydi**):

```bash
sudo ufw allow in on wg0 to any port 53 proto udp
sudo ufw allow in on wg0 to any port 53 proto tcp
sudo ufw status | grep -E '^53'                    # 53/udp on wg0, 53/tcp on wg0 (va (v6)) — boshqa 53 qoidasi yo‘q
```

**Tekshiruv (VPS’da):**

```bash
sudo ss -H -ltnup | grep -E ':53[[:space:]]'       # faqat 10.66.0.1:53 (unbound, udp+tcp) va 127.0.0.53/127.0.0.54 (systemd-resolved)
dig +short @10.66.0.1 admin.ggpin.uz A             # 10.66.0.1
dig +short @10.66.0.1 admin.ggpin.uz AAAA          # bo‘sh
dig +short @10.66.0.1 ggpin.uz A                   # VPS’ning ochiq IP’si — uzatish ishlaydi
resolvectl status | grep -E 'DNS Servers'          # xostning resolver’i o‘zgarmagan (127.0.0.1 yoki 10.66.0.1 yo‘q)
sudo bash /opt/ggpin/vps/preflight.sh --before-pull   # README-2 12-qadamdan keyin (fayl o‘shanda paydo bo‘ladi); «WireGuard DNS» bo‘limida FAIL yo‘q
```

`sudo reboot` dan keyin `ss` va `dig` qatorlari yana bir xil bo‘lishi kerak (`ip-freebind` tekshiruvi).

**Tekshiruv (VPN o‘chiq, tashqi kompyuterdan):** `nmap -Pn -p 53 <VPS_IPv4>` — `filtered`; `nslookup ggpin.uz <VPS_IPv4>` — javob yo‘q
(timeout). Javob kelsa — **to‘xtang**: ochiq resolver; ufw va panel qoidalarini qayta ko‘ring.

**Preflight (`preflight-dns.sh`)** FAIL qiladi: 53-portda `10.66.0.1` va loopback’dan boshqa manzil (`0.0.0.0`, `*`, `[::]`, ochiq IP)
tinglasa; `10.66.0.1:53` da udp yoki tcp yo‘q bo‘lsa; unbound o‘rnatilmagan, yoqilmagan, ishlamayotgan, config xato yoki `interface`
faqat `10.66.0.1` emas bo‘lsa; `log-queries` yoki `log-replies` `no` emas bo‘lsa; ufw’da `53/udp` yoki `53/tcp on wg0` yo‘q bo‘lsa (ochiq 53 qoidasi preflight.sh’ning ufw bo‘limida FAIL);
`admin.ggpin.uz` A javobi faqat `10.66.0.1` emas yoki AAAA bo‘sh emas bo‘lsa. WARN: boshqa nom uzatilmasa, `unbound-resolvconf`
`masked` emas, `dig` yo‘q yoki `compose.env` da `ADMIN_DOMAIN` yo‘q bo‘lsa. `compose.env` dagi
`ADMIN_DOMAIN` boshqa bo‘lsa, unbound config’dagi nom ham o‘shanga almashtiriladi (preflight shuni so‘raydi).

---

## 17. Telefon peer’ini qo‘shish (kalit telefonda yaratiladi)

Private kalit telefondan **chiqmaydi**. QR-kod ishlatilmaydi: u kalitni serverda yaratib, telefonga ko‘chirishni talab qiladi.

1. Telefonga rasmiy **WireGuard** ilovasi (Google Play / App Store, «WireGuard Development Team»).
2. Ilovada: **+** → **Create from scratch**. Nomi: `ggpin`. **Generate** (private key) — ilova public kalitni ko‘rsatadi.
3. **Interface:** Addresses — `10.66.0.4/32` (ega telefoni) yoki `10.66.0.5/32` (sherik telefoni); DNS servers — `10.66.0.1`.
   Listen port va MTU bo‘sh qoladi.
4. **Add peer:** Public key — server kaliti (`sudo cat /etc/wireguard/server.pub`); Endpoint — `<VPS_IP>:51820`;
   Allowed IPs — `10.66.0.1/32`; Persistent keepalive — `25`. **Save.**
5. Telefondagi public kalitni serverga yuboring. Public kalit sir emas, lekin yo‘lda almashtirilmasin: VPS’ga yozgach, birinchi va oxirgi
   6 belgisini telefon ekranidagi bilan solishtiring.
6. VPS’da `/etc/wireguard/wg0.conf` oxiriga (keyin `sudo systemctl restart wg-quick@wg0`, `sudo wg show` — yangi peer bor):

   ```ini
   [Peer]
   # owner phone
   PublicKey = <owner phone public key>
   AllowedIPs = 10.66.0.4/32
   ```

7. Caddyfile’da `10.66.0.4/32` va `10.66.0.5/32` allaqachon bor (repo’dagi `deploy/proxy/Caddyfile`). Yangi Caddyfile VPS’ga
   tushgach: `$C up -d --force-recreate proxy` (`../proxy/README.md` §5–6). Keyingi qurilma (`10.66.0.6`, ...) — 4-qadamdagi
   «Yangi peer» tartibi: `wg0.conf` + Caddyfile + shu jadval.
8. **Telefon sozlamasi:** Android — Settings → Private DNS: **Off** yoki **Automatic** (aniq provayder nomi yozilgan bo‘lsa, telefon
   VPN’dagi DNS’ni chetlab o‘tadi va admin 404 beradi). Chrome → Settings → Privacy → **Use secure DNS**: o‘chiq yoki «current provider».
   iPhone: iCloud **Private Relay** yoqilgan bo‘lsa, Safari’da admin 404 berishi mumkin — shu tarmoq uchun o‘chiring. Firefox: DNS over
   HTTPS (Settings → Privacy → DNS over HTTPS) **Off** yoki «Default Protection» — aks holda u ham VPN’dagi DNS’ni chetlab o‘tadi.
9. **Xavfsizlik (majburiy):** telefonda ekran qulfi (PIN yoki biometrik) yoqilgan bo‘lishi shart — qulfsiz telefonda VPN profili va admin
   sessiyasi qo‘lga tushgan telefon bilan birga ketadi. WireGuard tunnelini **faqat admin kerak bo‘lganda** yoqing, ishdan keyin o‘chiring
   (doimiy «Always-on VPN» / «On Demand» yoqilmaydi).

**Tekshiruv (telefonda):**

1. VPN yoqilgan: `https://admin.ggpin.uz` ochiladi, login ishlaydi. VPS’da oxirgi so‘rov manbai telefon manzili bo‘lishi shart:
   `$C logs --since 2m proxy | grep '"host":"admin.ggpin.uz"' | tail -n 1 | grep -o '"remote_ip":"[^"]*"'` → `"remote_ip":"10.66.0.4"`.
2. VPN yoqilgan: boshqa sayt (masalan `https://ggpin.uz`) ham ochiladi — uzatish ishlaydi.
3. VPN o‘chirilgan: `https://admin.ggpin.uz` — **404** (ochiq DNS → ochiq IP).
4. VPS’da `sudo wg show wg0` — telefon peer’ida `latest handshake` bor.

Regressiya (faqat **lokal kompyuterda**, VPS’da emas — skript `10.66.0.0/24` yoki `wg0` route’i bor xostda ishlamaydi): Caddyfile
o‘zgarsa `bash deploy/proxy/admin-vpn-test.sh` (Docker, lokal image’lar; `.2–.5` o‘tadi, `.1`, `.6`, boshqalar 404; kutilgan
`SUMMARY fail=0`). `preflight-dns.sh` o‘zgarsa `bash deploy/vps/preflight-dns-test.sh` (stub’lar, tarmoqsiz).

---

## 18. Telefon yo‘qolsa yoki almashtirilsa

Darhol (boshqa sherik bajaradi), README-2 13-qadam tartibida. CLI qanday chaqirilishi — README-2 7-qadamdagi `ops-cli` qatori:

```bash
O="sudo --preserve-env=SSH_CONNECTION docker compose -p ggpin --env-file /etc/ggpin/compose.env exec -e SSH_CONNECTION -e SUDO_USER api node dist/cli/ops-cli.js"
```

0. **Admin akkauntini o‘chirish (birinchi):** `$O admin:list` → telefon egasining `adminId` si; keyin
   `$O admin:deactivate <adminId> --reason "Telefon yo‘qoldi, sessiyalar yopildi" --operator <ism>` (sabab 10–500 belgi). Bu
   akkauntni o‘chiradi va **barcha sessiyalarini** (kompyuterdagisi ham) tugatadi — telefonda ochiq qolgan admin sessiyasi ham.
   `--confirm-last-owner` faqat boshqa faol OWNER qolmasa kerak (CLI o‘zi aytadi).
1. **WireGuard:** `wg0.conf` dan shu telefonning `[Peer]` bo‘limini o‘chirish, `sudo systemctl restart wg-quick@wg0`, `sudo wg show` —
   uning public kaliti yo‘q. Shundan keyin telefondagi admin sessiyasi (cookie) ham ishlamaydi: admin faqat tunnel ichidan ochiladi.
2. **Telegram:** telefonda Telegram bo‘lgan bo‘lsa — boshqa qurilmadan Settings → Devices’da uning sessiyasini yopish (admin login
   Telegram akkaunti orqali).
3. **Caddyfile:** yangi telefon **o‘sha manzilni** (`10.66.0.4`) **yangi kalit** bilan oladi — Caddyfile o‘zgarmaydi. Yangi telefon
   bo‘lmasa yoki odam chiqib ketsa — manzil `@not_vpn` dan va 15-qadam jadvalidan olib tashlanadi, proxy qayta yaratiladi.
4. **Tekshiruv:** AuditLog’da `ip` = shu telefon manzili bo‘lgan amallar (yo‘qolgan vaqtdan beri) — kutilmagan amal bormi; README-2
   13-qadamning 4–6-bandlari (Hostinger, sirlar) — telefonda shu sirlar yoki panel kirishi bo‘lgan bo‘lsa.
5. **Qayta yoqish:** 1–4 tugagach va yangi telefon (17-qadam, yangi kalit) yoki faqat kompyuter bilan ishlash tayyor bo‘lganda —
   `$O admin:reactivate <adminId> --reason "Yangi qurilma sozlandi, peer almashtirildi" --operator <ism>`. Eski sessiyalar baribir
   tugatilgan bo‘ladi: egasi qaytadan kiradi.

Davomi va umumiy tartib: [README.md](README.md) 4-qadam (peer qo‘shish), [../proxy/README.md](../proxy/README.md) §6 (admin’ga kirish).
