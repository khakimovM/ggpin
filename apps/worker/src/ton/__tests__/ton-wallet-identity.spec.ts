import { keyPairFromSeed } from '@ton/crypto';
import { WalletContractV5R1 } from '@ton/ton';
import { rawAddress } from '../ton-address';
import type { TonNetwork } from '../ton-mnemonic';
import { TON_NETWORK_GLOBAL_ID, TonWallet, walletContractFor } from '../ton-wallet';

// K8 (security audit L-3): the SENT_ELSEWHERE fence compares wallet ADDRESSES (the incident's
// transfer vs the worker's wallet, the CLI's new wallet vs every incident's), which stands for
// comparing KEYS only while the worker derives exactly one address per key: W5R1, subwallet 0,
// workchain 0, the network's global id (ton-wallet.ts). This test restates those constants on its
// own and must fail if the worker's derivation changes; the change then needs a key-based check.
// The seed is a fixed public test pattern (never a real wallet's), so the address can be pinned.

const SEED = Buffer.alloc(32, 0x4b);
const keyPair = keyPairFromSeed(SEED);
const NETWORKS: readonly TonNetwork[] = ['mainnet', 'testnet'];

/** The one derivation the fence assumes, with its constants written out here. */
function pinnedDerivation(network: TonNetwork, subwalletNumber = 0, workchain = 0): string {
  const contract = WalletContractV5R1.create({
    publicKey: keyPair.publicKey,
    walletId: {
      networkGlobalId: network === 'mainnet' ? -239 : -3,
      context: { walletVersion: 'v5r1', workchain, subwalletNumber },
    },
  });
  return rawAddress(contract.address);
}

describe('one address per key (K8 address equality = key equality)', () => {
  it('the network ids are the TON ones (mainnet -239, testnet -3)', () => {
    expect(TON_NETWORK_GLOBAL_ID).toEqual({ mainnet: -239, testnet: -3 });
  });

  it.each(NETWORKS)('%s: the wallet is W5R1, subwallet 0, workchain 0 of its key', (network) => {
    const wallet = new TonWallet(keyPair, network, true);
    expect(wallet.rawAddress).toBe(pinnedDerivation(network));
    expect(wallet.address.workChain).toBe(0);
    expect(rawAddress(walletContractFor(keyPair.publicKey, network).address)).toBe(
      wallet.rawAddress,
    );
    expect(wallet.own.publicKey.equals(keyPair.publicKey)).toBe(true);
  });

  it('the same key under another subwallet or workchain is another address (why they are pinned)', () => {
    const base = pinnedDerivation('mainnet');
    expect(pinnedDerivation('mainnet', 1)).not.toBe(base);
    expect(pinnedDerivation('mainnet', 0, -1)).not.toBe(base);
    expect(pinnedDerivation('testnet')).not.toBe(base);
  });

  it('a golden address: a change in the derivation (or the library) shows up here', () => {
    expect(new TonWallet(keyPair, 'mainnet', true).rawAddress).toBe(
      '0:498560ecfa443b60cd07aae34fc640f6f5c0749bd5f64b1a46b52af9020f7275',
    );
  });
});
