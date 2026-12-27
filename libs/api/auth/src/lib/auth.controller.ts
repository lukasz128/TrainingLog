import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';

import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import {
  AuthTokens,
  LoginCredentials,
  RefreshTokenRequest,
  RegisterCredentials,
  UserProfile,
} from './auth.types';
import { CurrentUserId } from './current-user-id.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly root: AuthService) {}

  @Post('/login')
  @Header('Cache-Control', 'no-store')
  login(@Body() loginCredentials: LoginCredentials): Promise<AuthTokens> {
    return this.root.login(loginCredentials);
  }

  @Post('/refresh')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  refresh(@Body() { refreshToken }: RefreshTokenRequest): Promise<AuthTokens> {
    return this.root.refresh(refreshToken);
  }

  @Post('/register')
  register(@Body() registerCredentials: RegisterCredentials) {
    return this.root.register(registerCredentials);
  }

  @UseGuards(AuthGuard)
  @Get('/me')
  me(@CurrentUserId() userId: string): Promise<UserProfile> {
    return this.root.getProfile(userId);
  }
}
