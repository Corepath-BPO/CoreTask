import { describe, expect, it } from 'vitest';

import { keepOpener, readOpener } from './rule-opener';

describe('keepOpener', () => {
  it('carries the opener into the next entry, and nothing else', () => {
    const ruleOpener = { href: '/projects/p-1/board', index: 2 };

    expect(keepOpener({ ruleOpener, __TSR_index: 3 })).toEqual({ ruleOpener });
  });

  it('starts the next entry empty when there is no opener', () => {
    expect(keepOpener({ __TSR_index: 3 })).toEqual({});
  });
});

describe('readOpener', () => {
  it('returns the opener an entry carries, as the same object', () => {
    const opener = { href: '/projects/p-1/board?view=v-1', index: 4 };

    expect(readOpener(opener)).toBe(opener);
  });

  it.each([
    ['nothing', undefined],
    ['a string', '/projects/p-1/board'],
    ['no index', { href: '/projects/p-1/board' }],
    ['a fractional index', { href: '/projects/p-1/board', index: 1.5 }],
    ['an absolute url', { href: 'https://example.com/', index: 1 }],
    ['a protocol-relative url', { href: '//example.com/', index: 1 }],
    ['a relative path', { href: 'projects/p-1/board', index: 1 }],
  ])('ignores %s', (_label, value) => {
    expect(readOpener(value)).toBeUndefined();
  });
});
