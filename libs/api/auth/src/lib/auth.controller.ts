import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';

import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import {
  LoginCredentials,
  RegisterCredentials,
  UserProfile,
} from './auth.types';
import { CurrentUserId } from './current-user-id.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly root: AuthService) {}

  @Post('/login')
  async login(@Body() loginCredentials: LoginCredentials) {
    return await this.root.login(loginCredentials);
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
