/** The per-chat send gate of the tg-outbox (`SET … NX PX`): at most one message a second. */
export const chatGateKey = (chatId: string): string => `tg-outbox:chat:${chatId}`;
