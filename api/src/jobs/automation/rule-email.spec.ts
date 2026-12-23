import { composeRuleEmail } from './rule-email';

describe('composeRuleEmail', () => {
  const request = {
    to: 'ada@example.com',
    subject: 'Lease <ending>',
    body: 'Unit 12 renews soon.\n\nCall the tenant & confirm.',
    taskId: 't-1',
    taskTitle: 'Renew <12>',
    ruleName: 'Renewal nudge',
  };

  it('writes the rule’s words, the task link and the rule’s name', () => {
    const email = composeRuleEmail(request, 'http://localhost:5173/');

    expect(email).toMatchObject({ to: 'ada@example.com', subject: 'Lease <ending>' });
    expect(email.text).toBe(
      'Unit 12 renews soon.\n\nCall the tenant & confirm.\n\nRenew <12>\nhttp://localhost:5173/my-tasks?task=t-1\n\nSent by the rule “Renewal nudge”.',
    );
  });

  it('escapes what people wrote in the HTML part', () => {
    const email = composeRuleEmail(request, 'http://localhost:5173');

    // Matched on the text and its closing tag rather than the whole opening
    // tag: the paragraph carries the layout's inline styles, and this test is
    // about escaping, not about what the shell looks like this month.
    expect(email.html).toContain('>Call the tenant &amp; confirm.</p>');
    expect(email.html).toContain('>Renew &lt;12&gt;</a>');
    expect(email.html).not.toContain('<12>');
  });

  it('renders into the branded shell', () => {
    const html = composeRuleEmail(request, 'http://localhost:5173').html ?? '';

    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('src="http://localhost:5173/email/coretask-logo.png" alt="CoreTask"');
    // The rule's name belongs below the card, not in the body.
    expect(html).toContain('Sent by the rule “Renewal nudge”.');
    // Every `<tr>` the shell emits has to sit inside a table — a loose row is
    // invalid markup that Outlook silently drops.
    expect(html.split('<table').length).toBe(html.split('</table>').length);
  });
});

describe('a rule’s email to somebody outside the workspace', () => {
  const letter = (body: string) =>
    composeRuleEmail(
      {
        to: 'owner@mail.example.com',
        subject: 'Your check-in',
        body,
        taskId: 't-1',
        taskTitle: 'Internal title',
        ruleName: 'Invite owners',
        contact: { fromName: 'Acme', replyTo: 'mia@acme.example.com', key: 'k-1' },
      },
      'http://localhost:5173',
    );

  it('is the rule’s words, with nothing of CoreTask’s in it', () => {
    const email = letter('Hi Ada,\n\nGood morning!\nMia');

    expect(email).toMatchObject({
      to: 'owner@mail.example.com',
      subject: 'Your check-in',
      text: 'Hi Ada,\n\nGood morning!\nMia',
      fromName: 'Acme',
      replyTo: 'mia@acme.example.com',
    });
    expect(email.html).toContain('Good morning!<br>Mia</p>');
    for (const part of [email.text, email.html]) {
      expect(part).not.toMatch(/coretask|localhost|Internal title|Invite owners|my-tasks/i);
    }
  });

  it('makes a link on its own line a button, and one in a sentence a link', () => {
    const email = letter(
      'See [our site](https://acme.example.com/a?b=1&c=2).\n\n[Book a time](https://book.example.com/mia)\n\nOr https://acme.example.com/help.',
    );

    expect(email.html).toMatch(
      /<td bgcolor[^>]*><a href="https:\/\/book\.example\.com\/mia"[^>]*>Book a time<\/a>/,
    );
    expect(email.html).toContain('href="https://acme.example.com/a?b=1&amp;c=2"');
    // The full stop ends the sentence rather than the address.
    expect(email.html).toContain('>https://acme.example.com/help</a>.</p>');
    expect(email.text).toBe(
      'See our site: https://acme.example.com/a?b=1&c=2.\n\nBook a time: https://book.example.com/mia\n\nOr https://acme.example.com/help.',
    );
  });

  it('escapes what the fields held, and links nothing but the web', () => {
    const html = letter(
      'Hi <b>Ada</b>\n\n[Click](javascript:alert(1)) [x"y](https://a.example.com)',
    ).html as string;

    expect(html).toContain('Hi &lt;b&gt;Ada&lt;/b&gt;');
    expect(html).not.toContain('href="javascript');
    expect(html).toContain('>x&quot;y</a>');
  });
});
