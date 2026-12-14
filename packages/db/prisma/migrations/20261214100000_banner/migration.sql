-- Migration banner (2026-12-14): the store banners the OWNER manages in the admin panel (docs/04
-- «Bannerlar»). Additive only: one new table with its indexes, an FK to MediaAsset, a CHECK and
-- two rows. No existing table, column or row is changed.
--
-- * Banner: titles and texts in uz and ru, an optional button (two texts + href), an optional
--   picture (a MediaAsset by sha256, ON DELETE RESTRICT: a picture a banner shows never goes away;
--   MediaAsset is insert-only anyway), a glyph and a theme by name, sortOrder, isActive.
-- * Banner_values_check: the same bounds as the admin body (packages/shared admin-banner-schemas):
--   texts 1..120 / 1..300 / 1..32 characters, the uz/ru text pair and the button triple are all
--   or nothing, the href an internal path (one leading `/`, never `//` or `/\`) or `https://`,
--   at most 512 characters, no whitespace or control character; the theme and glyph lists;
--   sortOrder 0..9999. The api checks more (canonical URL, no IP literal or punycode host).
-- * The two rows are the banners the web store drew from its own texts until now (referral 1%,
--   Premium as a gift), so the store looks the same right after the deploy. Fixed ids, ON
--   CONFLICT DO NOTHING: running this file twice adds nothing.
-- * Privileges: the api role gets SELECT, INSERT, DELETE and column UPDATEs
--   (deploy/postgres/grants.sql).
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "Banner" (
    "id" TEXT NOT NULL,
    "titleUz" TEXT NOT NULL,
    "titleRu" TEXT NOT NULL,
    "textUz" TEXT,
    "textRu" TEXT,
    "buttonTextUz" TEXT,
    "buttonTextRu" TEXT,
    "href" TEXT,
    "imageSha256" TEXT,
    "icon" TEXT,
    "theme" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Banner_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Banner_isActive_sortOrder_idx" ON "Banner"("isActive", "sortOrder");

-- CreateIndex
CREATE INDEX "Banner_imageSha256_idx" ON "Banner"("imageSha256");

-- AddForeignKey
ALTER TABLE "Banner" ADD CONSTRAINT "Banner_imageSha256_fkey" FOREIGN KEY ("imageSha256") REFERENCES "MediaAsset"("sha256") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Banner" ADD CONSTRAINT "Banner_values_check" CHECK (
  char_length("titleUz") BETWEEN 1 AND 120
  AND char_length("titleRu") BETWEEN 1 AND 120
  AND ("textUz" IS NULL) = ("textRu" IS NULL)
  AND ("textUz" IS NULL OR char_length("textUz") BETWEEN 1 AND 300)
  AND ("textRu" IS NULL OR char_length("textRu") BETWEEN 1 AND 300)
  AND ("href" IS NULL) = ("buttonTextUz" IS NULL)
  AND ("href" IS NULL) = ("buttonTextRu" IS NULL)
  AND ("buttonTextUz" IS NULL OR char_length("buttonTextUz") BETWEEN 1 AND 32)
  AND ("buttonTextRu" IS NULL OR char_length("buttonTextRu") BETWEEN 1 AND 32)
  AND (
    "href" IS NULL
    OR (
      char_length("href") BETWEEN 1 AND 512
      AND "href" !~ '[[:space:][:cntrl:]]'
      AND (
        "href" LIKE 'https://_%'
        OR (left("href", 1) = '/' AND left("href", 2) NOT IN ('//', '/\'))
      )
    )
  )
  AND ("imageSha256" IS NULL OR "imageSha256" ~ '^[0-9a-f]{64}$')
  AND ("icon" IS NULL OR "icon" IN ('percent', 'gift', 'star', 'crown', 'gamepad', 'zap'))
  AND "theme" IN ('primary', 'premium', 'accent', 'soft')
  AND "sortOrder" BETWEEN 0 AND 9999
);

-- The two banners of the store until now (packages/i18n store.catalog.promo.*).
INSERT INTO "Banner" ("id", "titleUz", "titleRu", "textUz", "textRu", "buttonTextUz",
  "buttonTextRu", "href", "imageSha256", "icon", "theme", "sortOrder", "isActive", "updatedAt")
VALUES
  ('banner-default-referral',
   'Do‘stlaringizni taklif qiling — har bir xariddan 1% bonus',
   'Приглашайте друзей — 1% бонус с каждой покупки',
   'Taklif havolangizni Profil sahifasida oling.',
   'Ссылку-приглашение возьмите в разделе «Профиль».',
   'Havolani olish', 'Получить ссылку', '/store/profile',
   NULL, 'percent', 'primary', 10, true, CURRENT_TIMESTAMP),
  ('banner-default-gift',
   'Premiumni do‘stingizga sovg‘a qiling',
   'Подарите Premium другу',
   'Faqat username kerak — 1–2 daqiqada ulanadi.',
   'Нужен только username — подключится за 1–2 минуты.',
   'Sovg‘a qilish', 'Подарить', '/store/products/telegram-premium',
   NULL, 'gift', 'premium', 20, true, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
