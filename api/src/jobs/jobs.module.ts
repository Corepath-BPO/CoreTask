import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';

import { AppConfigService } from '../config/app-config.service';
import { RedisService } from '../redis/redis.service';

import { EmailQueue } from './email/email.queue';
import { QueueName } from './queue-names';
import { SmsQueue } from './sms/sms.queue';
import { WebhookQueue } from './webhook/webhook.queue';

/**
 * Producer side of the queue layer: registers the BullMQ connection and the
 * queues, but no processors. Consumers live in `WorkerModule` so the API
 * process never competes with the worker for jobs.
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [RedisService, AppConfigService],
      useFactory: (redis: RedisService, config: AppConfigService) => ({
        connection: redis.connectionOptions(),
        prefix: config.queues.prefix,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: { age: 3_600, count: 1_000 },
          removeOnFail: { age: 86_400 },
        },
      }),
    }),
    BullModule.registerQueue({ name: QueueName.EMAIL }),
    BullModule.registerQueue({ name: QueueName.MAINTENANCE }),
    BullModule.registerQueue({ name: QueueName.AUTOMATION }),
    BullModule.registerQueue({ name: QueueName.WEBHOOK }),
    BullModule.registerQueue({ name: QueueName.SMS }),
    BullModule.registerQueue({ name: QueueName.IMPORT }),
    BullModule.registerQueue({ name: QueueName.ASANA_WRITE_BACK }),
  ],
  providers: [EmailQueue, SmsQueue, WebhookQueue],
  exports: [BullModule, EmailQueue, SmsQueue, WebhookQueue],
})
export class JobsModule {}
