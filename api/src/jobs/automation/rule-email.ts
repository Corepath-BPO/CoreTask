import { escapeHtml } from '../../common/utils/rich-text.util';
import { paragraph, renderEmailHtml } from '../../integrations/email/email.layout';
import type { MessageEmailJobData, RuleEmailRequest } from '../queue-names';

/**
 * A rule's email as it is sent: the rule's words, then the task they are
 * about with a link to it, then which rule wrote — so a recipient can tell an
 * automated note from a person's, and find the rule to change it.
 *
 * One to somebody outside the workspace is a letter instead: see below.
 */
export function composeRuleEmail(request: RuleEmailRequest, webUrl: string): MessageEmailJobData {
  if (request.contact) return composeContactEmail(request, request.contact);

  const link = `${webUrl.replace(/\/$/, '')}${request.path ?? `/my-tasks?task=${request.taskId}`}`;
  const footer = `Sent by the rule “${request.ruleName}”.`;
  const text = [request.body, `${request.taskTitle}\n${link}`, footer]
    .filter((part) => part.trim() !== '')
    .join('\n\n');
  const paragraphs = request.body
    .split(/\n{2,}/)
    .filter((part) => part.trim() !== '')
    .map((part) => paragraph(escapeHtml(part).replace(/\n/g, '<br>')))
    .join('');
  const html = renderEmailHtml({
    webUrl,
    preheader: request.body.trim() || request.taskTitle,
    heading: request.subject,
    bodyHtml: paragraphs,
    cta: { label: request.taskTitle, href: link },
    footnote: escapeHtml(footer),
  });
  return { to: request.to, subject: request.subject, text, html };
}

/** `[Book a time](https://…)`, or a bare address. */
const LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)|https?:\/\/[^\s<>"]+/g;
/** A link with a line to itself, which is drawn as a button. */
const BUTTON = /^\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)$/;

const LETTER_FONT = "'Segoe UI', Helvetica, Arial, sans-serif";

/**
 * A rule's email to somebody outside the workspace: its words, and nothing of
 * CoreTask's. They have no account, so a link to the task would be a locked
 * door, and the task's name and the rule's are the team's own notes.
 */
function composeContactEmail(
  request: RuleEmailRequest,
  contact: NonNullable<RuleEmailRequest['contact']>,
): MessageEmailJobData {
  const blocks = request.body.split(/\n{2,}/).filter((part) => part.trim() !== '');

  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(request.subject)}</title></head>`,
    `<body style="margin:0;padding:24px;background:#ffffff;color:#1f2937;font-family:${LETTER_FONT};font-size:15px;line-height:1.6;">`,
    '<div style="max-width:600px;">',
    ...blocks.map(letterBlock),
    '</div></body></html>',
  ].join('');

  return {
    to: request.to,
    subject: request.subject,
    text: request.body.replace(LINK, (written, label?: string, href?: string) =>
      label && href ? `${label}: ${href}` : written,
    ),
    html,
    fromName: contact.fromName,
    ...(contact.replyTo ? { replyTo: contact.replyTo } : {}),
  };
}

function letterBlock(block: string): string {
  const button = BUTTON.exec(block.trim());
  if (button) {
    // The colour is on the cell so the shape survives in Outlook, as in the shell.
    return [
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">',
      '<tr><td bgcolor="#1f2937" style="border-radius:6px;">',
      `<a href="${escapeHtml(button[2] as string)}" style="display:inline-block;padding:12px 22px;font-family:${LETTER_FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">`,
      `${escapeHtml(button[1] as string)}</a></td></tr></table>`,
    ].join('');
  }
  return `<p style="margin:0 0 16px;">${linked(block).replace(/\n/g, '<br>')}</p>`;
}

/** The text escaped, with its links made links. */
function linked(text: string): string {
  let html = '';
  let from = 0;
  for (const match of text.matchAll(LINK)) {
    // A full stop after a bare address ends the sentence, not the address.
    const written = match[2] ? match[0] : match[0].replace(/[.,;:!?)\]]+$/, '');
    const href = match[2] ?? written;
    html += escapeHtml(text.slice(from, match.index));
    html += `<a href="${escapeHtml(href)}" style="color:#1d4ed8;">${escapeHtml(match[1] ?? written)}</a>`;
    from = match.index + written.length;
  }
  return html + escapeHtml(text.slice(from));
}
