import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthEnvironmentVariables, durationToSeconds } from './auth.config';
import { AuthController } from './auth.controller';
import { User } from './auth.entity';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService<AuthEnvironmentVariables, true>,
      ): JwtModuleOptions => ({
        // getOrThrow: never sign or verify with an undefined secret, even if
        // this module is ever imported without the app-level env validation.
        secret: config.getOrThrow('JWT_SECRET', { infer: true }),
        signOptions: {
          expiresIn: durationToSeconds(
            config.getOrThrow('JWT_ACCESS_TTL', { infer: true }),
          ),
        },
      }),
    }),
  ],
  providers: [AuthService, PasswordHasher],
  controllers: [AuthController],
})
export class AuthModule {}
