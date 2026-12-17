import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  accessTokenJwtModuleOptions,
  readAccessTokenSettings,
} from './access-token';
import { AuthEnvironmentVariables } from './auth.config';
import { AuthController } from './auth.controller';
import { User } from './auth.entity';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';
import { RefreshSession } from './refresh-session.entity';
import { RefreshSessionService } from './refresh-session.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, RefreshSession]),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AuthEnvironmentVariables, true>) =>
        accessTokenJwtModuleOptions(readAccessTokenSettings(config)),
    }),
  ],
  providers: [AuthService, PasswordHasher, RefreshSessionService],
  controllers: [AuthController],
})
export class AuthModule {}
