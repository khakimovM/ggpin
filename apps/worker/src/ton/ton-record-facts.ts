import type {
  Message,
  Transaction,
  TransactionActionPhase,
  TransactionBouncePhase,
  TransactionComputePhase,
  TransactionDescription,
} from '@ton/core';
import { hashHex, rawAddress } from './ton-address';
import type { TonAccountState } from './ton-gateway';

// What `ton:selftest --record` keeps of a transaction (S12, plan Q-15): the fields the classifier,
// TON_BOUNCE_FEE_MAX_NANO, destGraceSec and the fake chain are checked against (settled from the
// 2026-12-10 run; ton-selftest-recorded-chain.spec.ts compares the fake chain with it) - fees,
// `now` (the chain timestamp), `aborted`, the compute / action / bounce phases, the messages'
// values and bounce flags. Parsed locally from the BOC the gateway returned (@ton/core), because
// toncenter's JSON does not carry `aborted` or the phases. Addresses and hashes are written raw
// here and shortened by the sanitizer before anything reaches a file.

type Plain = Record<string, unknown>;

function computeOf(phase: TransactionComputePhase): Plain {
  if (phase.type === 'skipped') return { type: 'skipped', reason: phase.reason };
  return {
    type: 'vm',
    success: phase.success,
    accountActivated: phase.accountActivated,
    gasFees: phase.gasFees,
    gasUsed: phase.gasUsed,
    exitCode: phase.exitCode,
    vmSteps: phase.vmSteps,
  };
}

function actionOf(phase: TransactionActionPhase | null | undefined): Plain | null {
  if (phase === null || phase === undefined) return null;
  return {
    success: phase.success,
    valid: phase.valid,
    noFunds: phase.noFunds,
    resultCode: phase.resultCode,
    totalFwdFees: phase.totalFwdFees ?? null,
    totalActionFees: phase.totalActionFees ?? null,
    totalActions: phase.totalActions,
    skippedActions: phase.skippedActions,
    messagesCreated: phase.messagesCreated,
  };
}

function bounceOf(phase: TransactionBouncePhase | null | undefined): Plain | null {
  if (phase === null || phase === undefined) return null;
  if (phase.type === 'negative-funds') return { type: phase.type };
  if (phase.type === 'no-funds') {
    return { type: phase.type, requiredForwardFees: phase.requiredForwardFees };
  }
  return { type: phase.type, messageFees: phase.messageFees, forwardFees: phase.forwardFees };
}

function descriptionOf(d: TransactionDescription): Plain {
  if (d.type !== 'generic') return { type: d.type };
  return {
    type: d.type,
    aborted: d.aborted,
    destroyed: d.destroyed,
    creditFirst: d.creditFirst,
    storageFees: d.storagePhase?.storageFeesCollected ?? null,
    storageStatusChange: d.storagePhase?.statusChange ?? null,
    credit: d.creditPhase?.credit.coins ?? null,
    compute: computeOf(d.computePhase),
    action: actionOf(d.actionPhase),
    bounce: bounceOf(d.bouncePhase),
  };
}

function messageOf(message: Message): Plain {
  const info = message.info;
  if (info.type === 'internal') {
    return {
      type: info.type,
      src: rawAddress(info.src),
      dest: rawAddress(info.dest),
      valueNano: info.value.coins,
      bounce: info.bounce,
      bounced: info.bounced,
      forwardFee: info.forwardFee,
      createdLt: info.createdLt,
      createdAt: info.createdAt,
      withInit: message.init !== null && message.init !== undefined,
    };
  }
  if (info.type === 'external-in') {
    return { type: info.type, dest: rawAddress(info.dest), importFee: info.importFee };
  }
  return { type: info.type, src: rawAddress(info.src), createdLt: info.createdLt };
}

export function recordTxFacts(tx: Transaction): Plain {
  return {
    account: tx.address.toString(16).padStart(64, '0'),
    lt: tx.lt,
    hash: hashHex(tx.hash()),
    prevLt: tx.prevTransactionLt,
    now: tx.now,
    totalFeesNano: tx.totalFees.coins,
    oldStatus: tx.oldStatus,
    endStatus: tx.endStatus,
    description: descriptionOf(tx.description),
    inMessage: tx.inMessage === undefined || tx.inMessage === null ? null : messageOf(tx.inMessage),
    outMessages: [...tx.outMessages.values()].map(messageOf),
  };
}

export function recordStateFacts(state: TonAccountState): Plain {
  return {
    status: state.status,
    balanceNano: state.balanceNano,
    chainTime: state.chainTime,
    lastTx: state.lastTx === null ? null : { lt: state.lastTx.lt, hash: state.lastTx.hash },
    dataBytes: state.data === null ? null : state.data.length,
  };
}
