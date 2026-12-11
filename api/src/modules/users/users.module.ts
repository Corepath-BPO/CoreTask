import { Module } from '@nestjs/common';

import { StorageModule } from '../../integrations/storage/storage.module';

import { AvatarController, AvatarImageController } from './avatar.controller';
import { AvatarService } from './avatar.service';
import { ProfileController } from './profile.controller';
import { SignupPolicyService } from './signup-policy.service';
import { UsersService } from './users.service';

@Module({
  imports: [StorageModule],
  controllers: [ProfileController, AvatarController, AvatarImageController],
  providers: [UsersService, AvatarService, SignupPolicyService],
  exports: [UsersService, AvatarService, SignupPolicyService],
})
export class UsersModule {}
