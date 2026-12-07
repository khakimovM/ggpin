// Delivery for the ggpin ops monitor (P11-S8 [A]): the separate "ops" Telegram bot (its token only
// in this container, D-73 (9)) and the external dead-man (Healthchecks.io). Secrets are read from
// Docker secret files and never logged: errors print the HTTP status or the error code only.
import { readFileSync } from 'node:fs';

export function readSecret(file) {
  try {
    const v = readFileSync(file, 'utf8').trim();
    return v.length ? v : null;
  } catch {
    return null;
  }
}

const TOKEN_FORMAT = /^\d{5,15}:[A-Za-z0-9_-]{30,100}$/;

/**
 * Sends `text` to every chat id; resolves to the list of chat ids that failed. Each recipient is
 * tried twice (D-53 (7): every owner must receive every alert, one failing chat never blocks the
 * others).
 */
export async function sendTelegram({ apiBase, token, chatIds, text, timeoutMs = 10000 }) {
  if (!token || !TOKEN_FORMAT.test(token)) throw new Error('ops bot token missing or malformed');
  const failed = [];
  for (const chatId of chatIds) {
    let ok = false;
    for (let attempt = 1; attempt <= 2 && !ok; attempt++) {
      try {
        const res = await fetch(`${apiBase}/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        ok = res.ok;
        if (!ok) console.error(`[monitor] telegram: chat ${chatId} HTTP ${res.status}`);
      } catch (e) {
        console.error(`[monitor] telegram: chat ${chatId} ${e?.cause?.code ?? e?.name ?? 'error'}`);
      }
    }
    if (!ok) failed.push(chatId);
  }
  return failed;
}

/** Pings the dead-man URL (suffix '' = alive, '/fail' = alive but something is broken). */
export async function pingDeadman(url, suffix = '', timeoutMs = 10000) {
  if (!url) return false;
  try {
    const res = await fetch(`${url}${suffix}`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) console.error(`[monitor] dead-man ping HTTP ${res.status}`);
    return res.ok;
  } catch (e) {
    console.error(`[monitor] dead-man ping ${e?.cause?.code ?? e?.name ?? 'error'}`);
    return false;
  }
}

/** "{name}" placeholders from params; unknown placeholders stay visible (a missing param is a bug). */
export function format(messages, key, params = {}) {
  const tpl = messages[key] ?? key;
  return tpl.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
}
