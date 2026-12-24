import { UnrecoverableError } from 'bullmq';

import { SmsNotSentError } from '../../integrations/sms/twilio.client';

import { SmsProcessor } from './sms.processor';

describe('SmsProcessor', () => {
  const sms = { send: jest.fn() };
  const failures = { record: jest.fn().mockResolvedValue(undefined) };
  const run = (attemptsMade = 0) =>
    new SmsProcessor(sms as never, failures as never).process({
      data: {
        to: '+17132220143',
        body: 'Hi',
        taskId: 't-1',
        ruleId: 'r-1',
        key: 'k-1',
        runLogId: 'log-1',
      },
      attemptsMade,
      opts: { attempts: 5 },
    } as never);

  beforeEach(() => failures.record.mockClear());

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

  it('tells the rule’s run once a text is given up on, and not before', async () => {
    const busy = new Error('Busy.');
    sms.send.mockRejectedValueOnce(busy);
    await expect(run(3)).rejects.toBe(busy);
    expect(failures.record).not.toHaveBeenCalled();

    sms.send.mockRejectedValueOnce(busy);
    await expect(run(4)).rejects.toBe(busy);
    expect(failures.record).toHaveBeenLastCalledWith('log-1', '+17132220143', 'Busy.');

    sms.send.mockRejectedValueOnce(new SmsNotSentError('A landline.'));
    await expect(run()).rejects.toThrow(UnrecoverableError);
    expect(failures.record).toHaveBeenLastCalledWith('log-1', '+17132220143', 'A landline.');
  });
});
