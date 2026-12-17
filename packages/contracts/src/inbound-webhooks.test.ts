import { describe, expect, it } from 'vitest';

import {
  INBOUND_WEBHOOK_DEFAULT_TITLE,
  INBOUND_WEBHOOK_TOKEN_PREFIX,
  inboundFieldText,
  isInboundWebhookToken,
  listInboundFields,
  readInboundField,
  renderInboundTemplate,
} from './inbound-webhooks';

/** Roughly what GoHighLevel's Webhook action posts for a contact. */
const ghl = {
  contact_id: 'c-123',
  first_name: 'Ada',
  last_name: 'Lovelace',
  full_name: 'Ada Lovelace',
  email: 'ada@example.com',
  phone: '+15125550100',
  tags: ['lead', 'austin'],
  'Lead Source': 'Zillow',
  location: { id: 'loc-1', name: 'Texas Renters' },
  customData: { budget: 1800, pets: false },
  attachments: [{ url: 'https://files.test/a.pdf' }],
  empty: null,
};

describe('readInboundField', () => {
  it('follows dots and indexes, and takes a key that is the whole path as it is', () => {
    expect(readInboundField(ghl, 'location.name')).toBe('Texas Renters');
    expect(readInboundField(ghl, 'tags.1')).toBe('austin');
    expect(readInboundField(ghl, 'tags[0]')).toBe('lead');
    expect(readInboundField(ghl, 'attachments[0].url')).toBe('https://files.test/a.pdf');
    expect(readInboundField(ghl, ' Lead Source ')).toBe('Zillow');
    expect(readInboundField({ 'a.b': 1, a: { b: 2 } }, 'a.b')).toBe(1);
  });

  it('finds nothing where there is nothing, without reading inherited keys', () => {
    expect(readInboundField(ghl, 'location.zip')).toBeUndefined();
    expect(readInboundField(ghl, 'full_name.first')).toBeUndefined();
    expect(readInboundField(ghl, 'constructor')).toBeUndefined();
    expect(readInboundField(ghl, '')).toBeUndefined();
    expect(readInboundField('text', 'length')).toBeUndefined();
  });
});

describe('inboundFieldText', () => {
  it('writes plain values as they are, lists of them joined, and the rest as JSON', () => {
    expect(inboundFieldText('x')).toBe('x');
    expect(inboundFieldText(1800)).toBe('1800');
    expect(inboundFieldText(false)).toBe('false');
    expect(inboundFieldText(null)).toBe('');
    expect(inboundFieldText(['lead', 'austin'])).toBe('lead, austin');
    expect(inboundFieldText({ id: 'loc-1' })).toBe('{"id":"loc-1"}');
  });
});

describe('renderInboundTemplate', () => {
  it('fills placeholders and keeps the text around them', () => {
    expect(renderInboundTemplate('New lead: {{ full_name }} ({{phone}})', ghl)).toBe(
      'New lead: Ada Lovelace (+15125550100)',
    );
  });

  it('tries options left to right, and takes a quoted one as written', () => {
    expect(renderInboundTemplate('{{ company || email }}', ghl)).toBe('ada@example.com');
    expect(renderInboundTemplate('{{ company || empty || "No company" }}', ghl)).toBe('No company');
    expect(renderInboundTemplate("{{ company || 'n/a' }}", ghl)).toBe('n/a');
    expect(renderInboundTemplate('{{ company }}', ghl)).toBe('');
  });

  it('names the contact with the default title', () => {
    expect(renderInboundTemplate(INBOUND_WEBHOOK_DEFAULT_TITLE, ghl)).toBe('Ada Lovelace');
    expect(renderInboundTemplate(INBOUND_WEBHOOK_DEFAULT_TITLE, { email: 'x@y.test' })).toBe(
      'x@y.test',
    );
    expect(renderInboundTemplate(INBOUND_WEBHOOK_DEFAULT_TITLE, {})).toBe('');
  });

  it('leaves braces that are not a placeholder alone', () => {
    expect(renderInboundTemplate('{ name } {{ }} {{{ email }}}', ghl)).toBe(
      '{ name }  {ada@example.com}',
    );
  });
});

describe('listInboundFields', () => {
  it('lists every field by the path a template names it with, in order', () => {
    expect(listInboundFields(ghl)).toEqual([
      { path: 'contact_id', text: 'c-123' },
      { path: 'first_name', text: 'Ada' },
      { path: 'last_name', text: 'Lovelace' },
      { path: 'full_name', text: 'Ada Lovelace' },
      { path: 'email', text: 'ada@example.com' },
      { path: 'phone', text: '+15125550100' },
      { path: 'tags', text: 'lead, austin' },
      { path: 'Lead Source', text: 'Zillow' },
      { path: 'location.id', text: 'loc-1' },
      { path: 'location.name', text: 'Texas Renters' },
      { path: 'customData.budget', text: '1800' },
      { path: 'customData.pets', text: 'false' },
      { path: 'attachments.0.url', text: 'https://files.test/a.pdf' },
      { path: 'empty', text: '' },
    ]);
  });

  it('stops at the limit', () => {
    expect(listInboundFields(ghl, 3).map((field) => field.path)).toEqual([
      'contact_id',
      'first_name',
      'last_name',
    ]);
  });

  it('lists nothing for a payload that is not an object', () => {
    expect(listInboundFields('text')).toEqual([]);
    expect(listInboundFields({})).toEqual([]);
  });
});

describe('isInboundWebhookToken', () => {
  it('takes the prefix and 32 URL-safe characters, and nothing else', () => {
    expect(isInboundWebhookToken(`${INBOUND_WEBHOOK_TOKEN_PREFIX}${'a'.repeat(32)}`)).toBe(true);
    expect(isInboundWebhookToken(`${INBOUND_WEBHOOK_TOKEN_PREFIX}${'a_-9Z'.repeat(6)}ab`)).toBe(
      true,
    );
    expect(isInboundWebhookToken(`${INBOUND_WEBHOOK_TOKEN_PREFIX}${'a'.repeat(31)}`)).toBe(false);
    expect(isInboundWebhookToken(`ctk_${'a'.repeat(32)}`)).toBe(false);
    expect(isInboundWebhookToken(`${INBOUND_WEBHOOK_TOKEN_PREFIX}${'a'.repeat(31)}!`)).toBe(false);
  });
});
