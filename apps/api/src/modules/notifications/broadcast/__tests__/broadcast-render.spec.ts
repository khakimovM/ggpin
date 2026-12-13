import { renderBroadcast, type BroadcastContent } from '../broadcast-render';

const content: BroadcastContent = {
  textUz: 'Yangi <b>aksiya</b> & "chegirma" <a href="https://evil.test">bu yerda</a>',
  textRu: 'Новая акция <script>x</script>',
  buttonTextUz: 'Ochish',
  buttonTextRu: 'Открыть',
  buttonUrl: 'https://ggpin.uz/promo',
};

describe('renderBroadcast (docs/07 «Rassilka», D-106)', () => {
  it('escapes the owner text: typed HTML stays text, never markup or a hidden link', () => {
    const { html } = renderBroadcast(content, 'uz');
    expect(html).toBe(
      'Yangi &lt;b&gt;aksiya&lt;/b&gt; &amp; "chegirma" &lt;a href="https://evil.test"&gt;bu yerda&lt;/a&gt;',
    );
    expect(html).not.toContain('<');
  });

  it.each(['uz', 'ru'] as const)('%s: own text and only the own button', (locale) => {
    const rendered = renderBroadcast(content, locale);
    expect(rendered).toMatchSnapshot();
    expect(rendered.replyMarkup?.inline_keyboard).toEqual([
      [{ text: locale === 'ru' ? 'Открыть' : 'Ochish', url: 'https://ggpin.uz/promo' }],
    ]);
  });

  it('without a button there is no keyboard at all (no opt-out button, D-106)', () => {
    const rendered = renderBroadcast(
      { ...content, buttonTextUz: null, buttonTextRu: null, buttonUrl: null },
      'uz',
    );
    expect(rendered.replyMarkup).toBeNull();
  });
});
