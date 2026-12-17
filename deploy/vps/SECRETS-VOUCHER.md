# Sovg‘a kartasi kalitlari (`voucher_enc_key`, `voucher_hash_key`): yozish, almashtirish, zaxira

> Kim bajaradi: **ega**. Qachon: kartalar sotuvi yoqilishidan oldin. Qoidalar va `C`, `E`, `mk` — [SECRETS.md](SECRETS.md) 0 va 1.
> Qaror: D-115. Umumiy model: `docs/10-SECURITY.md`.

- Uch fayl, **hammasi birga yoki hech biri**:

  | Fayl                  | Kim o‘qiydi            | Nima uchun                                   |
  | --------------------- | ---------------------- | -------------------------------------------- |
  | `voucher_enc_key`     | `worker` (10003, 0400) | sotib olingan kodni shifrlaydi               |
  | `voucher_enc_key_api` | `api` (10001, 0400)    | o‘sha kalit nusxasi: egasiga kodni ochadi    |
  | `voucher_hash_key`    | `worker` (10003, 0400) | bir kod ikki marta kelganini topadi (`HMAC`) |

- **Kalitlar yo‘q bo‘lsa ham do‘kon ishlaydi:** `compose.env` da uch `..._SOURCE` bo‘lmasa `/dev/null` ulanadi, kartalar o‘chiq turadi.
- Fayl bor-u buzuq (bo‘sh, huquqi keng, noto‘g‘ri format, hamyon yoki Fragment kaliti bilan bir xil) — `worker` yoki `api` **ishga
  tushmaydi**, Stars va Premium ham to‘xtaydi. Shuning uchun har o‘zgarishdan keyin `(healthy)` ni tekshiring.

## 1. Yaratish (faqat birinchi marta)

`voucher_enc_key` ning har qatori — `<versiya>:<base64, 32 bayt>`. `mk` mavjud faylga tegmaydi.

```bash
sudo -v
openssl rand -base64 32 | sed 's/^/1:/' | mk voucher_enc_key 10003
openssl rand -base64 32 | mk voucher_hash_key 10003
sudo cat /etc/ggpin/secrets/voucher_enc_key | mk voucher_enc_key_api 10001
sudo sh -c "stat -c '%n %a %u:%g' /etc/ggpin/secrets/voucher_*"      # 400; 10003, 10003, api nusxasi 10001
```

**Darhol zaxira to‘plamini yangilang** (SECRETS.md 5). Boshqa kalitlardan farqi: bu kalit yo‘qolsa sotilgan kodlarni hech kim ocholmaydi.

## 2. Ulash

Yozadigan buyruq ([SECRETS-BUYPIN.md](SECRETS-BUYPIN.md) 1 dagi bilan bir xil; yo‘l sir emas, kalit buyruq qatoriga tushmaydi):

```bash
# Sir bo‘lmagan bitta sozlamani yozadi: setv <fayl> <NOM> <qiymat>. Yozilmasa xato qaytaradi va && zanjiri to‘xtaydi.
setv() {
  local rc=0
  { printf '%s=%s\n' "$2" "$3" | sudo install -m 0600 /dev/stdin /run/ggpin-setv && $E "/etc/ggpin/$1" "$2" --from-env-line /run/ggpin-setv; } || rc=1
  sudo rm -f /run/ggpin-setv
  [ "$rc" = 0 ] || echo "STOP: $2 yozilmadi" >&2
  return "$rc"
}
S=/etc/ggpin/secrets
sudo test -s $S/voucher_enc_key && sudo test -s $S/voucher_hash_key && sudo test -s $S/voucher_enc_key_api \
  && setv compose.env VOUCHER_ENC_KEY_SOURCE $S/voucher_enc_key \
  && setv compose.env VOUCHER_HASH_KEY_SOURCE $S/voucher_hash_key \
  && setv compose.env VOUCHER_ENC_KEY_API_SOURCE $S/voucher_enc_key_api \
  && $C up -d --force-recreate --no-deps api worker; sleep 60; $C ps api worker     # ikkalasi (healthy)
sudo bash /opt/ggpin/vps/preflight.sh --expect-running                              # uch fayl va nusxa tengligi: FAIL yo‘q
```

Fayllar bor-u `..._SOURCE` yozilmagan bo‘lsa `preflight.sh` WARN beradi: kartalar hali o‘chiq.

**Healthy bo‘lmasa darhol orqaga:**

```bash
for n in VOUCHER_ENC_KEY VOUCHER_HASH_KEY VOUCHER_ENC_KEY_API; do $E /etc/ggpin/compose.env "${n}_SOURCE" --unset; done
$C up -d --force-recreate --no-deps api worker
```

## 3. Almashtirish

**`voucher_enc_key`:** eski qator **hech qachon o‘chirilmaydi** — bazadagi kodlar u bilan shifrlangan va qayta yozilmaydi. Yangi qator
qo‘shiladi, eng katta versiya yangi kodlarni shifrlaydi. Tartib shart: worker yangi kalit bilan shifrlashni boshlaganda `api` uni
allaqachon bilishi kerak. Shuning uchun worker fayliga faqat `api` healthy bo‘lgandan keyin tegiladi.

1-qadam — yangi ro‘yxat, faqat `api` ga:

```bash
sudo bash -c 'set -eu; umask 077; s=/etc/ggpin/secrets; n=$s/.voucher_enc_key.next
  v=$(($(cut -s -d: -f1 "$s/voucher_enc_key" | sort -n | tail -n 1) + 1)); [ "$v" -gt 1 ] || { echo "STOP: voucher_enc_key formati" >&2; exit 1; }
  { awk 1 "$s/voucher_enc_key"; printf "%s:" "$v"; openssl rand -base64 32; } >"$n"
  install -m 0400 -o 10001 -g 10001 "$n" "$s/voucher_enc_key_api"; echo "versiya $v: api fayli tayyor"'
$C up -d --force-recreate --no-deps api; sleep 60; $C ps api                   # (healthy) bo‘lishi shart
```

`api` healthy **bo‘lmasa** to‘xtang, worker eski kalitda ishlayapti, orqaga:

```bash
sudo bash -c 'set -eu; s=/etc/ggpin/secrets; install -m 0400 -o 10001 -g 10001 "$s/voucher_enc_key" "$s/voucher_enc_key_api"; rm -f "$s/.voucher_enc_key.next"'
$C up -d --force-recreate --no-deps api
```

2-qadam — **faqat `api` healthy bo‘lgach**, worker:

```bash
sudo bash -c 'set -eu; s=/etc/ggpin/secrets; n=$s/.voucher_enc_key.next; cmp "$n" "$s/voucher_enc_key_api"
  chown 10003:10003 "$n"; chmod 0400 "$n"; mv -f "$n" "$s/voucher_enc_key"; echo "worker fayli tayyor"'
$C up -d --force-recreate --no-deps worker; sleep 60; $C ps worker             # (healthy)
sudo bash /opt/ggpin/vps/preflight.sh --expect-running                         # ikki qadam orasida FAIL beradi, shu yerda fail=0
```

Worker yangi kalit bilan ishga tushgach yangi qatorni olib tashlamang: u bilan shifrlangan kod bo‘lishi mumkin. Zaxira to‘plami yana
yangilanadi. Kalit **sizgan** bo‘lsa almashtirish eski kodlarni himoya qilmaydi: ular ochilgan deb hisoblanadi.

**`voucher_hash_key`** almashtirilmaydi: yangi kalit eski kodlarni tanimaydi va takror kod sezilmay qoladi.
