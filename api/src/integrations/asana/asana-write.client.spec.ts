import type { AppConfigService } from '../../config/app-config.service';

import { AsanaApiClient } from './asana-api.client';
import { AsanaWriteClient, AsanaWriteUncertainError } from './asana-write.client';

const TOKEN = 'test-token-not-a-real-one';

function makeClients() {
  const config = {
    asana: {
      accessToken: TOKEN,
      workspaceGid: '100',
      apiBaseUrl: 'https://asana.test/api/1.0',
      timeoutMs: 5_000,
      maxRequestsPerMinute: 1_500,
      concurrency: 4,
      enabled: true,
    },
  } as unknown as AppConfigService;
  const reader = new AsanaApiClient(config);
  reader.wait = jest.fn(() => Promise.resolve());
  const writer = new AsanaWriteClient(config, reader);
  writer.wait = jest.fn(() => Promise.resolve());
  return { reader, writer };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('AsanaWriteClient', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  it('sends Asana’s envelope with the token in the header alone', async () => {
    const { writer } = makeClients();
    fetchMock.mockResolvedValueOnce(json({ data: { gid: '9', name: 'Renamed' } }));

    await expect(writer.updateTask('9', { name: 'Renamed' }, 'name')).resolves.toMatchObject({
      gid: '9',
    });

    const [address, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(address).toBe('https://asana.test/api/1.0/tasks/9?opt_fields=name');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ data: { name: 'Renamed' } });
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TOKEN}`);
    expect(address).not.toContain(TOKEN);
  });

  it('waits out a 429 and sends again, for any write', async () => {
    const { writer, reader } = makeClients();
    const pause = jest.spyOn(reader.gate, 'pause');
    fetchMock
      .mockResolvedValueOnce(json({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(json({ data: { gid: 'story-1' } }));

    await expect(writer.addComment('9', '<body>Hi</body>')).resolves.toMatchObject({
      gid: 'story-1',
    });
    expect(pause).toHaveBeenCalledWith(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends an update again after a 5xx', async () => {
    const { writer } = makeClients();
    fetchMock
      .mockResolvedValueOnce(json({ errors: [{ message: 'Busy' }] }, 503))
      .mockResolvedValueOnce(json({ data: { gid: '9' } }));

    await expect(writer.updateTask('9', { completed: true }, 'completed')).resolves.toMatchObject({
      gid: '9',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never sends a create twice when Asana does not say whether it took it', async () => {
    const { writer } = makeClients();
    fetchMock.mockResolvedValueOnce(json({ errors: [{ message: 'Busy' }] }, 503));

    await expect(
      writer.createTask({ name: 'New', projects: ['1'] }, 'name'),
    ).rejects.toBeInstanceOf(AsanaWriteUncertainError);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(writer.addComment('9', '<body>Hi</body>')).rejects.toBeInstanceOf(
      AsanaWriteUncertainError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says what Asana refused, without sending again', async () => {
    const { writer } = makeClients();
    fetchMock.mockResolvedValueOnce(json({ errors: [{ message: 'assignee: Not a user' }] }, 400));

    await expect(writer.updateTask('9', { assignee: 'x' }, 'assignee')).rejects.toThrow(
      'Asana /tasks/9 failed (400): assignee: Not a user',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
