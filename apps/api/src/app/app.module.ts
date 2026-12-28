import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule, RefreshSession, User } from 'api-auth';
import {
  ActivityAlternativeGroup,
  StrengthActivity,
  StrengthActivityExercise,
  StrengthExerciseDictionary,
  StrengthModule,
  StrengthSet,
  TemplateAlternativeGroup,
  TemplateExercise,
  WorkoutTemplate,
} from 'strength-service';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { validateEnv } from './config/env.validation';
import { ThrottlingModule } from './config/throttling.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    TypeOrmModule.forRoot({
      type: process.env.DB_TYPE as 'postgres',
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      entities: [
        User,
        RefreshSession,
        StrengthActivity,
        StrengthActivityExercise,
        StrengthExerciseDictionary,
        StrengthSet,
        WorkoutTemplate,
        TemplateExercise,
        TemplateAlternativeGroup,
        ActivityAlternativeGroup,
      ],
      synchronize: true,
      autoLoadEntities: true,
    }),
    ThrottlingModule,
    AuthModule,
    StrengthModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
