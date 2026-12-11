import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';

import { Public } from '../../common/decorators/public.decorator';

import { AsanaWebhookReceiver } from './asana-webhook.receiver';

/**
 * Where Asana calls when an imported project changes. Not part of the API
 * people use: Asana is its only caller, and its signature is the whole of the
 * authentication. See `AsanaWebhookReceiver`.
 */
@ApiExcludeController()
@Controller('integrations/asana/webhooks')
export class AsanaWebhookController {
  constructor(private readonly receiver: AsanaWebhookReceiver) {}

  @Post(':id')
  @Public()
  // One busy project sends many deliveries a minute, all from Asana's addresses.
  @SkipThrottle()
  @HttpCode(HttpStatus.OK)
  async receive(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: RawBodyRequest<Request>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ received: true }> {
    const header = (name: string) => {
      const value = request.headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const { handshake } = await this.receiver.receive(id, {
      hookSecret: header('x-hook-secret'),
      signature: header('x-hook-signature'),
      rawBody: request.rawBody,
    });
    // The handshake is complete only when the secret comes back in this header.
    if (handshake) response.setHeader('X-Hook-Secret', handshake);
    return { received: true };
  }
}
