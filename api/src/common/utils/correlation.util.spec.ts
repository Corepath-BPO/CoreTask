import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common';

import { CreateTaskDto, UpdateTaskDto } from '../../modules/tasks/dto/task.dto';

import { withCorrelation } from './correlation.util';

describe('withCorrelation', () => {
  it('adds the writer’s id to the payload', () => {
    expect(withCorrelation({ id: 't1' }, 'tab-1')).toEqual({ id: 't1', correlationId: 'tab-1' });
  });

  it('leaves the payload as it was when the writer sent none', () => {
    const payload = { id: 't1' };

    expect(withCorrelation(payload, undefined)).toBe(payload);
  });
});

/*
 * The web app stamps every task create and edit with a correlation id. The
 * global pipe refuses a field a DTO does not declare, so without these every
 * save from the task panel would fail.
 */
describe('task DTOs and the correlation id', () => {
  // The options `createApp` gives the global pipe.
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
  });
  const body = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({
    type: 'body',
    metatype,
  });

  it('accepts one on a create and an edit', async () => {
    await expect(
      pipe.transform({ title: 'Call the vendor', correlationId: 'tab-1' }, body(CreateTaskDto)),
    ).resolves.toMatchObject({ correlationId: 'tab-1' });
    await expect(
      pipe.transform({ assigneeId: null, correlationId: 'tab-1' }, body(UpdateTaskDto)),
    ).resolves.toMatchObject({ correlationId: 'tab-1' });
  });

  it('refuses an empty or overlong one', async () => {
    for (const correlationId of ['', ' ', 'x'.repeat(65)]) {
      await expect(pipe.transform({ correlationId }, body(UpdateTaskDto))).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });
});
