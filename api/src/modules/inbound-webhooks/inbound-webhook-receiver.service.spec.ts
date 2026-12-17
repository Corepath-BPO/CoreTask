import { INBOUND_WEBHOOK_PAYLOAD_KEEP_BYTES } from '@coretask/contracts';

import { keep } from './inbound-webhook-receiver.service';

describe('keep', () => {
  it('keeps a request that fits as it was posted', () => {
    const body = { full_name: 'Ada Lovelace', location: { name: 'Texas Renters' } };
    expect(keep(body)).toEqual({ payload: body, truncated: false });
    expect(keep(undefined)).toEqual({ payload: null, truncated: false });
  });

  it('keeps the fields of one too large, by path, until they fill the room', () => {
    const body = {
      full_name: 'Ada Lovelace',
      notes: 'x'.repeat(5_000),
      history: Array.from({ length: 1_200 }, (_, index) => ({ step: `step ${index}` })),
    };
    const kept = keep(body);

    expect(kept.truncated).toBe(true);
    const payload = kept.payload as Record<string, string>;
    expect(payload['full_name']).toBe('Ada Lovelace');
    // A long value is cut, so one field cannot take all the room.
    expect(payload['notes']).toHaveLength(500);
    expect(payload['history.0.step']).toBe('step 0');
    expect(JSON.stringify(payload).length).toBeLessThanOrEqual(INBOUND_WEBHOOK_PAYLOAD_KEEP_BYTES);
  });
});
