import { createHarness, makeUser } from './bot-harness';
import { callbackUpdate } from './updates';

const ID = 700_301;

// docs/07 «Rassilka»: the «Yangiliklarni o‘chirish» button under every broadcast.
describe.each(['uz', 'ru'] as const)('broadcast opt-out button (%s)', (locale) => {
  it('turns marketing off, confirms in the user language and closes the spinner', async () => {
    const h = createHarness({ users: [makeUser(BigInt(ID), { locale })] });
    await h.send(callbackUpdate({ id: ID }, 'bc:optout'));
    expect(h.store.get(BigInt(ID))?.marketingOptOut).toBe(true);
    expect(h.callsOf('answerCallbackQuery')).toHaveLength(1);
    expect(h.payloads()).toMatchSnapshot();
  });

  it('a second press says the same again and stays opted out', async () => {
    const h = createHarness({ users: [makeUser(BigInt(ID), { locale, marketingOptOut: true })] });
    await h.send(callbackUpdate({ id: ID }, 'bc:optout'));
    expect(h.store.get(BigInt(ID))?.marketingOptOut).toBe(true);
    expect(h.callsOf('sendMessage')).toHaveLength(1);
  });

  it('a failed save closes the spinner, says nothing and reaches the bot error boundary', async () => {
    const h = createHarness({
      users: [makeUser(BigInt(ID), { locale })],
      usersOverride: { optOutOfMarketing: () => Promise.reject(new Error('db down')) },
    });
    await expect(h.send(callbackUpdate({ id: ID }, 'bc:optout'))).rejects.toThrow('db down');
    expect(h.callsOf('sendMessage')).toHaveLength(0);
    expect(h.callsOf('answerCallbackQuery')).toHaveLength(1);
  });
});
