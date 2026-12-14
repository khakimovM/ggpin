// Banner links the API must refuse with 400 (security audit of PR #73): M-1, an external link only
// to the brand's domain (and its subdomains) or t.me; L-1, internal paths that a decoding hop or
// the web's locale prefix would turn into another path.
export const REFUSED_BANNER_HREFS: readonly (readonly [string, string])[] = [
  ['a link to another site', 'https://example.com/'],
  ['a look-alike host ending in another domain', 'https://ggpin.uz.evil.com/'],
  ['a host with the brand inside a label', 'https://evilggpin.uz/'],
  ['a trailing-dot localhost', 'https://localhost./'],
  ['an IP behind a wildcard DNS', 'https://127.0.0.1.nip.io/'],
  ['an escaped slash path', '/%2F%2Fevil.test'],
  ['a locale-prefixed path', '/ru/store'],
];

/** Links the API accepts: the brand domain, a subdomain of it, t.me. */
export const ACCEPTED_EXTERNAL_BANNER_HREFS: readonly string[] = [
  'https://ggpin.uz/store',
  'https://shop.ggpin.uz/',
  'https://t.me/x',
];
