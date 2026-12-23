import { UnrecoverableError } from 'bullmq';

import { SmsNotSentError } from '../../integrations/sms/twilio.client';

import { SmsProcessor } from './sms.processor';

describe('SmsProcessor', () => {
  const sms = { send: jest.fn() };
  const run = () =>
    new SmsProcessor(sms as never).process({
      data: { to: '+17132220143', body: 'Hi', taskId: 't-1', ruleId: 'r-1', key: 'k-1' },
    } as never);

  it('gives up at once on a text that will not go, and leaves the rest to be retried', async () => {
    sms.send.mockRejectedValueOnce(new SmsNotSentError('A landline.'));
    await expect(run()).rejects.toThrow(UnrecoverableError);

    const busy = new Error('Busy.');
    sms.send.mockRejectedValueOnce(busy);
    await expect(run()).rejects.toBe(busy);

    sms.send.mockResolvedValueOnce(undefined);
    await run();
    expect(sms.send).toHaveBeenLastCalledWith({ to: '+17132220143', body: 'Hi' });
  });
});
