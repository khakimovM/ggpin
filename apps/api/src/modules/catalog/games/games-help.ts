// "How do I find my id?" of the games with no approved design sheet: one step per line, the style of
// the PUBG Mobile and MLBB texts in games-catalog.ts. Each text follows what at least two top-up
// stores' own guides say about the game (read 2026-12-18); where they disagree, the majority is
// written and nothing more precise than they agree on. Sources:
// - Free Fire: our approved SEO page (packages/i18n `seo…freeFire.id`).
// - Magic Chess: Go Go: eneba.com/support/article/how-to-top-up-magic-chess-go-go,
//   ldshop.gg/top-up/magic-chess-go-go.html (the "1234567 (1234)" form).
// - Honor of Kings: intercom.help/Swarmio-store/en/articles/12118903-honor-of-kings-direct-top-up,
//   topuplive.com/guide/en/how-to-find-honor-of-kings-uesr-id-and-name.html
// - Blood Strike: intercom.help/Swarmio-store/en/articles/12752115-blood-strike-direct-top-up,
//   topuplist.com/blogs/detail/blood-strike-top-up-guide-2026
// - Arena Breakout: intercom.help/Swarmio-store/en/articles/12117397-arena-breakout-direct-top-up,
//   topuplive.com/guide/en/where-is-my-arena-breakout-user-id.html (eneba.com says "Profile, upper
//   right": the minority, not written).
// - Delta Force: topuplive.com/news/delta-force-top-up-guide.html ("bottom-right corner ... the
//   profile icon or Delta Force logo ... near your username"), enjoygm.com/ms/top-up/delta-force.
// Standoff 2 has none: no guide we could check says where its id is, and a guess would send a player
// to the wrong screen. The page hides the button while a text is null.

export interface GameHelp {
  readonly helpUz: string;
  readonly helpRu: string;
}

const COPY_UZ = 'Raqamni nusxalab, shu yerga qo‘ying.';
const COPY_RU = 'Скопируйте номер и вставьте его сюда.';

/** The approved Free Fire page's own steps (packages/i18n `seo…freeFire.id.s1-s3`). */
export const FREE_FIRE_HELP: GameHelp = {
  helpUz:
    'O‘yin lobbisida chap yuqoridagi profilingizga bosing.\nNik yonida yoki ostida UID raqami turadi.\nShu raqam — Player ID. Uni nusxalab, shu yerga qo‘ying.',
  helpRu:
    'В лобби игры нажмите на свой профиль слева вверху.\nРядом с ником или под ним указан номер UID.\nЭто число и есть Player ID. Скопируйте его и вставьте сюда.',
};

export const MAGIC_CHESS_HELP: GameHelp = {
  helpUz:
    'O‘yinda chap yuqoridagi avatarga bosing.\nProfilda ID va server “12345678 (1234)” ko‘rinishida turadi.\nBirinchi raqam — Player ID, qavsdagisi — Zone ID.',
  helpRu:
    'В игре нажмите на аватар слева вверху.\nВ профиле ID и сервер указаны так: «12345678 (1234)».\nПервое число — Player ID, в скобках — Zone ID.',
};

export const HONOR_OF_KINGS_HELP: GameHelp = {
  helpUz: `O‘yinda chap yuqoridagi avatarga bosing.\nO‘ng yuqoridagi sozlamalar belgisini bosing.\n“UID”ni tanlang: shu raqam — Player ID.\n${COPY_UZ}`,
  helpRu: `В игре нажмите на аватар слева вверху.\nНажмите на значок настроек справа вверху.\nВыберите «UID»: это число и есть Player ID.\n${COPY_RU}`,
};

export const BLOOD_STRIKE_HELP: GameHelp = {
  helpUz: `O‘yinda chap yuqoridagi avatarga bosing.\nProfil sahifasida nik ostidagi ID raqamini toping.\n${COPY_UZ}`,
  helpRu: `В игре нажмите на аватар слева вверху.\nНа странице профиля найдите номер ID под ником.\n${COPY_RU}`,
};

export const ARENA_BREAKOUT_HELP: GameHelp = {
  helpUz: `Asosiy menyuda chap yuqoridagi avatarga bosing.\nProfil sahifasida nik ostidagi Player IDʼni toping.\n${COPY_UZ}`,
  helpRu: `В главном меню нажмите на аватар слева вверху.\nНа странице профиля найдите Player ID под ником.\n${COPY_RU}`,
};

export const DELTA_FORCE_HELP: GameHelp = {
  helpUz: `Asosiy menyuda o‘ng pastki burchakdagi profil belgisiga (yoki Delta Force logotipiga) bosing.\nPlayer ID — nik yonida chiqadigan raqam.\n${COPY_UZ}`,
  helpRu: `В главном меню нажмите на значок профиля (или логотип Delta Force) в правом нижнем углу.\nPlayer ID — число рядом с ником.\n${COPY_RU}`,
};
