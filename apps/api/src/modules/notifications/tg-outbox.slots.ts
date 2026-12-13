import type { NotifySource, TgOutboxPriority } from '@repo/shared';
import type { RedisClient } from 'bullmq';
import type { Redis } from 'ioredis';
import { chatGateKey } from './tg-outbox.gate-key';

// Per-chat send slots of the tg-outbox (P11-S6 audit M-1, rounds 3 and 4).
//
// Round 3 reserved a slot only after a job had found its chat's gate closed, so every job of a
// flood still went active once before it reserved, and a steady inflow (~25 jobs/s) to one chat
// ate the worker's global limiter (25/s): no other chat got a message out (SA M-1r). Its gate retry
// also re-reserved at the END of the line, which broke the order of a chat's messages (CR #2).
//
// Round 4: every job except an api critical one and the owner's code reserves its slot WHEN IT IS
// ADDED (TgOutboxEnqueuer) and is added delayed to it, so it never goes active before its turn.
// A chat's time is a grid of CHAT_SLOT_MS slots; each slot is held by at most one job. Order: a job
// sends only when no job with an earlier slot of its chat is still waiting (`turn`), so a chat's
// messages leave in slot order whatever the activation order. The send gate itself is unchanged
// (`SET tg-outbox:chat:<id> NX PX 1000` in TgOutboxConsumer): two messages to a chat are still a
// full second apart; a slot only decides the order and when a job comes back.
//
// Lanes (SA L-5, round 4; SA M-2, round 5): the jobs of a chat reserve on five lanes by source and
// tier: `wc:fulfillment`, `wc:bankfeed` (worker critical alerts), `n:api`, `n:fulfillment`,
// `n:bankfeed` (ordinary ones; one per worker role, so a bankfeed flood never holds back
// fulfillment's ordinary alerts). Slot i belongs to lane i mod 5; a lane takes any free slot within
// SLOT_HORIZON slots of now and only its own slots beyond that, always after its own last one. So
// one lane's flood holds the next few slots and then every fifth: another lane's message waits a few
// seconds, not the flood's length, and a lane alone after a burst sends one message per five slots. An api critical alert and the owner's code
// reserve nothing and take the gate as soon as it opens, ahead of every reserved job (audit M-1).
//
// A job without a slot of its own (a retry after a network error, a 429 coming back, a job added
// before round 4, a slot forgotten after a long stop) reserves the first free slot when it runs. A
// slot whose job has not come back SLOT_STALE_MS after it was due (the job was removed, its add
// failed) is forgotten, so it holds nobody up for long.

/** One slot of a chat's grid: a little more than the 1 s gate, so a few ms of jitter never collide. */
export const CHAT_SLOT_MS = 1_100;
/** The lanes of a chat, in slot order (slot i belongs to lane i mod 5). */
export const CHAT_LANES = [
  'wc:fulfillment',
  'wc:bankfeed',
  'n:api',
  'n:fulfillment',
  'n:bankfeed',
] as const;
export type ChatLane = (typeof CHAT_LANES)[number];
/** Slots from now in which a lane may take any free slot; beyond them only its own. */
export const SLOT_HORIZON = 5;
/** A slot whose job has not shown up this long after it was due is forgotten. */
export const SLOT_STALE_MS = 5_000;
/** A reserved job that waits for the gate comes back this long after it opens (api critical first). */
export const SLOT_RETRY_OFFSET_MS = 20;
const MAX_SCAN = 4_096;

/** The lane of a job, or null for one that reserves nothing (an api critical alert, the owner code). */
export function laneOf(priority: TgOutboxPriority, source: NotifySource): ChatLane | null {
  switch (priority) {
    case 'critical':
      return null;
    case 'workerCritical':
      if (source === 'bankfeed') return 'wc:bankfeed';
      return source === 'fulfillment' ? 'wc:fulfillment' : 'n:api';
    // A broadcast message (bulk, docs/07 «Rassilka») is an ordinary api message of its chat.
    case 'normal':
    case 'bulk':
      if (source === 'bankfeed') return 'n:bankfeed';
      return source === 'fulfillment' ? 'n:fulfillment' : 'n:api';
  }
}

/** The reserved slots of a chat (ZSET: job id → slot index on the Redis clock). */
export const chatGridKey = (chatId: string): string => `${chatGateKey(chatId)}:grid`;
/** The last slot each lane of a chat reserved (HASH). */
export const chatLanesKey = (chatId: string): string => `${chatGateKey(chatId)}:lanes`;
/** When each waiting job of a chat is due back (HASH: job id → epoch ms, Redis clock). */
export const chatSeenKey = (chatId: string): string => `${chatGateKey(chatId)}:seen`;

// KEYS: 1 gate, 2 grid, 3 lanes, 4 seen, 5 the job's BullMQ hash (reserve only).
// ARGV: 1 mode (reserve | turn), 2 job id, 3 lane index (-1: any free slot), 4 lane, 5 slot ms,
// 6 horizon, 7 lane count, 8 stale ms, 9 retry offset ms, 10 max scan.
// Redis' own clock (TIME), so every api replica uses one grid. reserve: -1 when the job already
// exists (its add will be a no-op), else the ms to delay its add. turn: 0 when it is this job's
// turn (the caller takes the gate), else the ms to wait. A job whose turn it is may send before its
// slot: nobody of its chat is ahead of it and the gate still keeps the second (and a backward step
// of the Redis clock, seen under WSL, never holds back a job of an idle chat).
const SLOT_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local job = ARGV[2]
local laneIdx = tonumber(ARGV[3])
local lane = ARGV[4]
local slot = tonumber(ARGV[5])
local horizon = tonumber(ARGV[6])
local lanes = tonumber(ARGV[7])
local stale = tonumber(ARGV[8])
local offset = tonumber(ARGV[9])
local maxScan = tonumber(ARGV[10])

local old = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', math.floor((now - stale) / slot), 'LIMIT', 0, 100)
for _, member in ipairs(old) do
  local due = tonumber(redis.call('HGET', KEYS[4], member) or '0')
  if due + stale < now then
    redis.call('ZREM', KEYS[2], member)
    redis.call('HDEL', KEYS[4], member)
  end
end

local function gateTtl()
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl > 0 then return ttl end
  return 0
end

local function keep(index)
  local ttl = index * slot - now + 4 * stale
  for i = 2, 4 do
    if redis.call('PTTL', KEYS[i]) < ttl then redis.call('PEXPIRE', KEYS[i], ttl) end
  end
end

local function reserve(idx)
  local first = math.ceil((now + gateTtl()) / slot)
  local g = first
  if idx >= 0 then
    local last = tonumber(redis.call('HGET', KEYS[3], lane) or '-1')
    if last + 1 > g then g = last + 1 end
  end
  local scanned = 0
  while true do
    local free = redis.call('ZCOUNT', KEYS[2], g, g) == 0
    if free and (idx < 0 or g < first + horizon or g % lanes == idx) then break end
    g = g + 1
    scanned = scanned + 1
    if scanned >= maxScan then
      local top = redis.call('ZREVRANGE', KEYS[2], 0, 0, 'WITHSCORES')
      local tail = tonumber(top[2] or '0')
      if tail + 1 > g then g = tail + 1 end
      break
    end
  end
  redis.call('ZADD', KEYS[2], g, job)
  if idx >= 0 then redis.call('HSET', KEYS[3], lane, g) end
  return g
end

if ARGV[1] == 'reserve' then
  if redis.call('EXISTS', KEYS[5]) == 1 then return -1 end
  local held = redis.call('ZSCORE', KEYS[2], job)
  local g = held and tonumber(held) or reserve(laneIdx)
  local wait = math.max(gateTtl(), g * slot - slot - now, 0)
  redis.call('HSET', KEYS[4], job, now + wait)
  -- After every write (CR #3, round 5): a key created by the HSET above gets its TTL too.
  keep(g)
  return wait
end

local held = redis.call('ZSCORE', KEYS[2], job)
local g = held and tonumber(held) or reserve(-1)
local ahead = redis.call('ZCOUNT', KEYS[2], '-inf', '(' .. g)
local ttl = gateTtl()
if ahead > 0 or ttl > 0 then
  local wait = ttl + offset + ahead * slot
  redis.call('HSET', KEYS[4], job, now + wait)
  keep(g)
  return wait
end
-- Its turn: the slot it holds (maybe reserved just now) is freed after the gate; until then it keeps a TTL.
if not held then keep(g) end
return 0
`;

/** Runs the slot script with these KEYS and ARGV (its reply). */
export type SlotScript = (keys: readonly string[], args: readonly string[]) => Promise<unknown>;

/** The slot script on an ioredis client (the api's RedisService): a plain EVAL. */
export function slotScriptOn(redis: Pick<Redis, 'eval'>): SlotScript {
  return (keys, args) => redis.eval(SLOT_SCRIPT, keys.length, ...keys, ...args);
}

const SLOT_COMMAND = 'ggpinChatSlot';
const defined = new WeakSet<object>();

/**
 * The slot script on a BullMQ queue client (adapter-neutral: defineCommand + runCommand, which
 * ioredis runs as EVALSHA with an EVAL fallback, the path the role ACL suites prove).
 */
export function slotScriptOnQueueClient(
  client: Pick<RedisClient, 'defineCommand' | 'runCommand'>,
): SlotScript {
  return (keys, args) => {
    if (!defined.has(client)) {
      client.defineCommand(SLOT_COMMAND, { numberOfKeys: keys.length, lua: SLOT_SCRIPT });
      defined.add(client);
    }
    return client.runCommand(SLOT_COMMAND, [...keys, ...args]) as Promise<unknown>;
  };
}

function slotKeys(chatId: string, jobKey: string): string[] {
  return [
    chatGateKey(chatId),
    chatGridKey(chatId),
    chatLanesKey(chatId),
    chatSeenKey(chatId),
    jobKey,
  ];
}

function slotArgs(mode: 'reserve' | 'turn', jobId: string, lane: ChatLane | null): string[] {
  const index = lane === null ? -1 : CHAT_LANES.indexOf(lane);
  return [
    mode,
    jobId,
    String(index),
    lane ?? 'any',
    String(CHAT_SLOT_MS),
    String(SLOT_HORIZON),
    String(CHAT_LANES.length),
    String(SLOT_STALE_MS),
    String(SLOT_RETRY_OFFSET_MS),
    String(MAX_SCAN),
  ];
}

async function runSlotScript(run: SlotScript, keys: string[], args: string[]): Promise<number> {
  const reply = await run(keys, args);
  const ms = Number(reply);
  // A reply that is not a number cannot happen with this script; wait one full slot.
  return Number.isFinite(ms) ? ms : CHAT_SLOT_MS;
}

/**
 * Reserves the next slot of `chatId` on `lane` for a job about to be added (`jobKey`: its BullMQ
 * hash, so an id that already exists reserves nothing). The ms to delay the add by (0: at once).
 */
export async function reserveChatSlot(
  run: SlotScript,
  chatId: string,
  jobId: string,
  jobKey: string,
  lane: ChatLane,
): Promise<number> {
  const ms = await runSlotScript(run, slotKeys(chatId, jobKey), slotArgs('reserve', jobId, lane));
  return Math.max(ms, 0);
}

/**
 * Is it this job's turn on its chat (no earlier slot waiting, the gate open)? 0: yes,
 * take the gate now; else the ms to wait. A job without a slot reserves the first free one.
 */
export function chatTurn(run: SlotScript, chatId: string, jobId: string): Promise<number> {
  return runSlotScript(run, slotKeys(chatId, chatGateKey(chatId)), slotArgs('turn', jobId, null));
}

/** Frees the slot of a job that has just taken its chat's gate. */
export async function releaseChatSlot(
  redis: Pick<Redis, 'zrem' | 'hdel'>,
  chatId: string,
  jobId: string,
): Promise<void> {
  await Promise.all([
    redis.zrem(chatGridKey(chatId), jobId),
    redis.hdel(chatSeenKey(chatId), jobId),
  ]);
}
