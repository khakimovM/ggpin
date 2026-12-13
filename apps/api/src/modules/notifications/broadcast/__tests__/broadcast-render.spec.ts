import { CB_BROADCAST_OPT_OUT, renderBroadcast, type BroadcastContent } from '../broadcast-render';

const content: BroadcastContent = {
  textUz: 'Yangi <b>aksiya</b> & "chegirma" <a href="https://evil.test">bu yerda</a>',
  textRu: 'Новая акция <script>x</script>',
  buttonTextUz: 'Ochish',
  buttonTextRu: 'Открыть',
  buttonUrl: 'https://ggpin.uz/promo',
};

describe('renderBroadcast (docs/07 «Rassilka»)', () => {
  it('escapes the owner text: typed HTML stays text, never markup or a hidden link', () => {
    const { html } = renderBroadcast(content, 'uz');
    expect(html).toBe(
      'Yangi &lt;b&gt;aksiya&lt;/b&gt; &amp; "chegirma" &lt;a href="https://evil.test"&gt;bu yerda&lt;/a&gt;',
    );
    expect(html).not.toContain('<');
  });

  it.each(['uz', 'ru'] as const)('%s: own text, own button, then the opt-out button', (locale) => {
    const rendered = renderBroadcast(content, locale);
    expect(rendered).toMatchSnapshot();
    const rows = rendered.replyMarkup.inline_keyboard;
    expect(rows).toHaveLength(2);
    expect(rows[1]?.[0]).toMatchObject({ callback_data: CB_BROADCAST_OPT_OUT });
  });

  it('without a button only the opt-out row is there', () => {
    const rendered = renderBroadcast(
      { ...content, buttonTextUz: null, buttonTextRu: null, buttonUrl: null },
      'uz',
    );
    expect(rendered.replyMarkup.inline_keyboard).toHaveLength(1);
  });
});
