import { EmailRefusedError } from '../../integrations/email/microsoft-graph.transport';
import { EmailJob } from '../queue-names';

import { EmailProcessor } from './email.processor';

describe('EmailProcessor, sending a rule’s email', () => {
  const email = { send: jest.fn() };
  const failures = { record: jest.fn().mockResolvedValue(undefined) };
  const message = { to: 'ada@mail.example.com', subject: 'Book your visit', text: 'Hi Ada' };

  const run = (attemptsMade: number, runLogId?: string) =>
    new EmailProcessor(email as never, {} as never, failures as never).process({
      name: EmailJob.MESSAGE,
      data: { ...message, ...(runLogId ? { runLogId } : {}) },
      attemptsMade,
      opts: { attempts: 5 },
    } as never);

  beforeEach(() => jest.clearAllMocks());

  it('sends the message without the name of the run it came from', async () => {
    email.send.mockResolvedValueOnce(undefined);

    await run(0, 'log-1');

    expect(email.send).toHaveBeenCalledWith(message);
    expect(failures.record).not.toHaveBeenCalled();
  });

  it('tells the run on the last attempt, and not before', async () => {
    const refused = new EmailRefusedError('No such mailbox');
    email.send.mockRejectedValue(refused);

    await expect(run(3, 'log-1')).rejects.toBe(refused);
    expect(failures.record).not.toHaveBeenCalled();

    await expect(run(4, 'log-1')).rejects.toBe(refused);
    expect(failures.record).toHaveBeenCalledWith('log-1', message.to, 'No such mailbox');
  });

  it('keeps the mail account’s own trouble out of the rule’s history', async () => {
    email.send.mockRejectedValue(new Error('token request failed (401): client secret expired'));

    await expect(run(4, 'log-1')).rejects.toThrow('client secret expired');

    expect(failures.record).toHaveBeenCalledWith(
      'log-1',
      message.to,
      'The mail server could not be reached',
    );
  });

  it('has no run to tell for a message that no rule sent', async () => {
    email.send.mockRejectedValue(new Error('Down.'));

    await expect(run(4)).rejects.toThrow('Down.');

    expect(failures.record).not.toHaveBeenCalled();
  });
});
