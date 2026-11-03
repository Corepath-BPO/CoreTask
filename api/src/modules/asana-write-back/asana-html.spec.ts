import { asanaComment, toAsanaHtml } from './asana-html';

const lookups = {
  person: (id: string) => (id === 'u-1' ? '111' : undefined),
  attachment: (id: string) => (id === 'a-1' ? '222' : undefined),
};

describe('toAsanaHtml', () => {
  it('turns paragraphs into lines', () => {
    expect(toAsanaHtml('<p>One</p><p>Two</p>', lookups)).toBe('<body>One\nTwo</body>');
  });

  it('keeps an empty paragraph as a blank line', () => {
    expect(toAsanaHtml('<p>One</p><p></p><p>Two</p>', lookups)).toBe('<body>One\n\nTwo</body>');
  });

  it('maps formatting onto the tags Asana has', () => {
    expect(
      toAsanaHtml('<p><b>a</b> <i>b</i> <strike>c</strike> <u>d</u> <code>e</code></p>', lookups),
    ).toBe('<body><strong>a</strong> <em>b</em> <s>c</s> <u>d</u> <code>e</code></body>');
  });

  it('puts lists and headings on lines of their own', () => {
    expect(
      toAsanaHtml(
        '<p>Intro</p><ul><li><p>one</p></li><li>two</li></ul><h3>Next</h3><p>Out</p>',
        lookups,
      ),
    ).toBe('<body>Intro\n<ul><li>one</li><li>two</li></ul>\n<h2>Next</h2>\nOut</body>');
  });

  it('escapes text and decodes entities for XML', () => {
    expect(toAsanaHtml('<p>a &amp; b &lt; c &nbsp;d &#39;e&#39;</p>', lookups)).toBe(
      "<body>a &amp; b &lt; c  d 'e'</body>",
    );
  });

  it('links a mention to the person in Asana, or leaves their name', () => {
    expect(
      toAsanaHtml(
        '<p>Hi <span data-mention="u-1">@Earl</span> and <span data-mention="u-9">@Ann</span></p>',
        lookups,
      ),
    ).toBe('<body>Hi <a data-asana-gid="111"/> and @Ann</body>');
  });

  it('keeps links with a safe address only', () => {
    expect(
      toAsanaHtml(
        '<p><a href="https://x.test/?a=1&amp;b=2" target="_blank">site</a> <a href="javascript:x">bad</a></p>',
        lookups,
      ),
    ).toBe('<body><a href="https://x.test/?a=1&amp;b=2">site</a> bad</body>');
  });

  it('keeps an image Asana already has, and drops the rest', () => {
    expect(
      toAsanaHtml(
        '<p><img data-attachment="a-1" alt=""><img data-attachment="a-2" alt=""></p>',
        lookups,
      ),
    ).toBe('<body><img data-asana-gid="222"/></body>');
  });

  it('closes what was left open, in order', () => {
    expect(toAsanaHtml('<p><strong><em>x</p>', lookups)).toBe(
      '<body><strong><em>x</em></strong></body>',
    );
  });

  it('drops tags Asana has no use for and keeps their words', () => {
    expect(toAsanaHtml('<div><span class="x">kept</span></div>', lookups)).toBe(
      '<body>kept</body>',
    );
  });

  it('takes text from before the editor as it is', () => {
    expect(toAsanaHtml('line one\nline <two>', lookups)).toBe(
      '<body>line one\nline &lt;two&gt;</body>',
    );
  });

  it('writes an empty body for no description', () => {
    expect(toAsanaHtml(null, lookups)).toBe('<body></body>');
  });
});

describe('asanaComment', () => {
  it('says whose words they are first', () => {
    expect(asanaComment('<p>Done &amp; dusted</p>', 'Maria Lopez', lookups)).toBe(
      '<body><strong>Maria Lopez (in CoreTask):</strong>\nDone &amp; dusted</body>',
    );
  });
});
