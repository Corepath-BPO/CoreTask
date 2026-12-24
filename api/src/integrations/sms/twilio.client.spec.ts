import { SmsService } from './sms.service';
import { SmsNotSentError, TwilioClient } from './twilio.client';

const settings = {
  accountSid: 'AC-test',
  authToken: 'token-never-sent',
  fromNumber: '+17135550100' as string | null,
  messagingServiceSid: null as string | null,
  baseUrl: 'http://127.0.0.1:9',
  timeoutMs: 5_000,
  enabled: true,
};
const text = { to: '+17132220143', body: 'Hi Ada' };

describe('TwilioClient', () => {
  const client = (sms: Partial<typeof settings> = {}) =>
    new TwilioClient({ sms: { ...settings, ...sms } } as never);

  let fetchMock: jest.SpyInstance;
  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  const sentForm = () =>
    Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[0][1].body as string));

  it('posts the message from the account’s number', async () => {
    fetchMock.mockResolvedValue(new Response('{"sid":"SM1"}', { status: 201 }));

    await client().send(text);

    const [address, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(address).toBe('http://127.0.0.1:9/2010-04-01/Accounts/AC-test/Messages.json');
    expect(init.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from('AC-test:token-never-sent').toString('base64')}`,
    });
    expect(sentForm()).toEqual({
      To: '+17132220143',
      Body: 'Hi Ada',
      From: '+17135550100',
      SmartEncoded: 'true',
    });
  });

  it('sends through a messaging service when there is one', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 201 }));

    await client({ messagingServiceSid: 'MG1' }).send(text);

    expect(sentForm()).toMatchObject({ MessagingServiceSid: 'MG1' });
    expect(sentForm()).not.toHaveProperty('From');
  });

  it('leaves a rate limit to be tried again, and nothing else Twilio refuses', async () => {
    fetchMock.mockResolvedValueOnce(new Response('slow down', { status: 429 }));
    const limited = await client()
      .send(text)
      .catch((error: unknown) => error);
    expect(limited).toBeInstanceOf(Error);
    expect(limited).not.toBeInstanceOf(SmsNotSentError);

    fetchMock.mockResolvedValueOnce(new Response('{"code":21610}', { status: 400 }));
    await expect(client().send(text)).rejects.toThrow(SmsNotSentError);
  });

  it('gives Twilio’s reason in words', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"code":21408,"message":"Not enabled for the region.","status":400}', {
        status: 400,
      }),
    );
    await expect(client().send(text)).rejects.toThrow(
      'Twilio refused the text (400): Not enabled for the region (21408)',
    );
  });

  it('never repeats a text that may have gone already', async () => {
    fetchMock.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(client().send(text)).rejects.toThrow(SmsNotSentError);

    // Refused at the door: nothing was sent, so it is safe to knock again.
    fetchMock.mockRejectedValueOnce(
      Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
    );
    const refused = await client()
      .send(text)
      .catch((error: unknown) => error);
    expect(refused).not.toBeInstanceOf(SmsNotSentError);
  });
});

describe('SmsService', () => {
  const twilio = { send: jest.fn().mockResolvedValue(undefined) };
  const service = (nodeEnv: string) => new SmsService({ nodeEnv } as never, twilio as never);

  beforeEach(() => twilio.send.mockClear());

  it('sends nothing from a test run, or to a number kept for fiction', async () => {
    await service('test').send(text);
    await service('production').send({ to: '+17135550142', body: 'Hi' });
    expect(twilio.send).not.toHaveBeenCalled();

    await service('production').send(text);
    expect(twilio.send).toHaveBeenCalledWith(text);
  });
});
