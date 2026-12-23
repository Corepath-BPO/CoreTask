import { describe, expect, it } from 'vitest';

import { contactEmailAddress, contactFieldOf, contactPhoneNumber } from './automation-contacts.js';

describe('the phone number a text goes to', () => {
  it.each([
    ['(713) 555-0100', '+17135550100'],
    ['713.555.0100', '+17135550100'],
    ['1 713 555 0100', '+17135550100'],
    ['+1 (713) 555-0100', '+17135550100'],
    [' 713–555–0100 ', '+17135550100'],
    ['+63 917 123 4567', '+639171234567'],
  ])('reads %s', (typed, dialled) => {
    expect(contactPhoneNumber(typed)).toBe(dialled);
  });

  it.each([
    [''],
    [null],
    ['555-0100'],
    ['713-555-0100 x12'],
    ['713-555-0100 / 832-555-0199'],
    ['713-555-0100 832-555-0199'],
    ['+1 555 0100'],
    ['000-000-0000'],
    ['call the office'],
  ])('refuses %s rather than guess', (typed) => {
    expect(contactPhoneNumber(typed)).toBeNull();
  });
});

describe('the address an email goes to', () => {
  it('takes one plain address', () => {
    expect(contactEmailAddress(' owner@mail.example.com ')).toBe('owner@mail.example.com');
  });

  it.each([[''], [undefined], ['owner'], ['a@x.com, b@x.com'], ['Ada <ada@x.com>'], ['a@x']])(
    'refuses %s',
    (typed) => {
      expect(contactEmailAddress(typed)).toBeNull();
    },
  );
});

it('reads the field a step names, and nothing for a blank one', () => {
  expect(contactFieldOf({ fieldId: 'f-1' })).toBe('f-1');
  expect(contactFieldOf({ fieldId: ' ' })).toBeNull();
  expect(contactFieldOf({})).toBeNull();
});
