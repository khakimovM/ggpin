import { NETWORK_FLAGS_REFUSED, networkFlagRefusals } from '../network-env';

// Every refused node flag (S7 audit N-3, p11 SA I-7) is caught on the command line (execArgv) and in
// NODE_OPTIONS, with or without a value, and in Node's `_` spelling too.

const underscore = (flag: string): string => `--${flag.slice(2).replace(/-/gu, '_')}`;

describe('networkFlagRefusals: every NETWORK_FLAGS_REFUSED entry', () => {
  it.each(NETWORK_FLAGS_REFUSED.map((flag) => [flag]))('%s', (flag) => {
    for (const token of [flag, `${flag}=1`, underscore(flag), `${underscore(flag)}=/x.cnf`]) {
      expect(networkFlagRefusals({}, [token])).toEqual([`node option ${flag} is set`]);
      expect(
        networkFlagRefusals({ NODE_OPTIONS: `--max-old-space-size=512 ${token}` }, []),
      ).toEqual([`NODE_OPTIONS ${flag} is set`]);
    }
  });

  it('other flags pass', () => {
    expect(
      networkFlagRefusals({ NODE_OPTIONS: '--max-old-space-size=512' }, ['--enable-source-maps']),
    ).toEqual([]);
  });

  it('the list holds the OpenSSL config (SA I-7) and the TLS weakening flags (SA I-5)', () => {
    expect(NETWORK_FLAGS_REFUSED).toEqual(
      expect.arrayContaining([
        '--openssl-config',
        '--openssl-shared-config',
        '--tls-keylog',
        '--tls-min-v1.0',
        '--tls-min-v1.1',
        '--tls-cipher-list',
      ]),
    );
  });
});
