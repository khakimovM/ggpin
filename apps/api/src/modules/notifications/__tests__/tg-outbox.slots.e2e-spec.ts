import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { chatGateKey } from '../tg-outbox.gate-key';
import {
  CHAT_LANES,
  CHAT_SLOT_MS,
  SLOT_HORIZON,
  chatGridKey,
  chatLanesKey,
  chatSeenKey,
  reserveChatSlot,
  slotScriptOn,
  type ChatLane,
} from '../tg-outbox.slots';

// P11-S6 round 5 (CR #4, SA I-3, R4-3b): the slot grid of tg-outbox.slots.ts, checked slot by slot on
// a real Redis (DB 15) with no worker and no clock-dependent waiting: which slot each reservation
// gets is decided by the script alone. A lane owns the slots i with i mod 5 = its index; beyond the
// horizon it takes only those, always after its own last one (CR #3: and every key it writes gets a
// TTL). Synthetic chat ids, unique per run; every key is deleted afterwards.
describe('tg-outbox chat slot grid (real Redis)', () => {
  const env = buildE2eEnv();
  const redis = new Redis(env.REDIS_URL);
  const run = slotScriptOn(redis);
  const chats: string[] = [];
  let seq = 0;

  const chat = (): string => {
    const id = String(Date.now() * 1_000 + (seq += 1));
    chats.push(id);
    return id;
  };
  const jobKey = (jobId: string): string => `bull:tg-outbox-slots-e2e:${jobId}`;
  const reserve = async (chatId: string, lane: ChatLane): Promise<number> => {
    const jobId = `slot-${randomUUID()}`;
    await reserveChatSlot(run, chatId, jobId, jobKey(jobId), lane);
    const score = await redis.zscore(chatGridKey(chatId), jobId);
    if (score === null) throw new Error('no slot reserved');
    return Number(score);
  };
  /** The current slot index on the Redis clock (what the script calls `first`, gate closed or not). */
  const slotNow = async (): Promise<number> => {
    const [sec, usec] = await redis.time();
    return Math.ceil((Number(sec) * 1_000 + Math.floor(Number(usec) / 1_000)) / CHAT_SLOT_MS);
  };

  afterAll(async () => {
    for (const id of chats) {
      await redis.del(chatGateKey(id), chatGridKey(id), chatLanesKey(id), chatSeenKey(id));
    }
    await redis.quit();
  });

  it('beyond the horizon each lane takes only its own slots, every fifth, in turn', async () => {
    const id = chat();
    const start = (await slotNow()) + 100;
    for (const lane of CHAT_LANES) await redis.hset(chatLanesKey(id), lane, String(start));
    const got = new Map<ChatLane, number[]>(CHAT_LANES.map((lane) => [lane, []]));
    for (let round = 0; round < 20; round += 1) {
      for (const lane of CHAT_LANES) got.get(lane)?.push(await reserve(id, lane));
    }
    const all = [...got.values()].flat();
    expect(new Set(all).size).toBe(all.length);
    for (const [lane, slots] of got) {
      const index = CHAT_LANES.indexOf(lane);
      expect(slots).toHaveLength(20);
      for (const slot of slots) {
        expect(slot % CHAT_LANES.length).toBe(index);
        expect(slot).toBeGreaterThan(start);
      }
      expect(slots.slice(1).map((slot, i) => slot - (slots[i] ?? 0))).toEqual(
        Array.from({ length: 19 }, () => CHAT_LANES.length),
      );
    }
  });

  it('one lane alone: any free slot within the horizon, then only its own', async () => {
    const id = chat();
    const lane: ChatLane = 'n:bankfeed';
    const first = await slotNow();
    const slots: number[] = [];
    for (let n = 0; n < 20; n += 1) slots.push(await reserve(id, lane));
    expect([...slots].sort((a, b) => a - b)).toEqual(slots);
    const beyond = slots.filter((slot) => slot >= first + SLOT_HORIZON + 1);
    expect(beyond.length).toBeGreaterThanOrEqual(13);
    for (const slot of beyond) expect(slot % CHAT_LANES.length).toBe(CHAT_LANES.indexOf(lane));
    // Another lane arriving now finds its own slot right after the borrowed ones, not after the flood.
    const other = await reserve(id, 'wc:fulfillment');
    expect(other % CHAT_LANES.length).toBe(0);
    expect(other).toBeLessThanOrEqual(first + 1 + SLOT_HORIZON + CHAT_LANES.length);
  });

  it('every key the first reservation writes has a TTL (CR #3)', async () => {
    const id = chat();
    await reserve(id, 'n:api');
    for (const key of [chatGridKey(id), chatLanesKey(id), chatSeenKey(id)]) {
      expect(await redis.pttl(key)).toBeGreaterThan(0);
    }
  });
});
