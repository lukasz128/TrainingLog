import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { LoginCredentials, RegisterCredentials } from 'api-auth';

// Same options as configureApp(), so this checks what the real server does.
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

const body = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({
  type: 'body',
  metatype,
});

async function messages(value: unknown, metatype: ArgumentMetadata['metatype']) {
  try {
    await pipe.transform(value, body(metatype));
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (
      (error as BadRequestException).getResponse() as { message: string[] }
    ).message;
  }
  throw new Error('expected a 400');
}

describe('credential DTOs + global ValidationPipe', () => {
  it('accepts and normalizes a valid login body', async () => {
    await expect(
      pipe.transform(
        { email: '  Dev@TrainingLog.LOCAL ', password: 'dev' },
        body(LoginCredentials),
      ),
    ).resolves.toEqual({ email: 'dev@traininglog.local', password: 'dev' });
  });

  it.each([
    [{}, /email/],
    [{ email: 'not-an-email', password: 'x' }, /email/],
    [{ email: 'a@b.co' }, /password/],
    [{ email: 'a@b.co', password: '' }, /password/],
    [{ email: 'a@b.co', password: 123 }, /password/],
    [{ email: 'a@b.co', password: 'x'.repeat(129) }, /password/],
  ])('rejects malformed login body %p with 400', async (value, pattern) => {
    expect((await messages(value, LoginCredentials)).join(' ')).toMatch(
      pattern,
    );
  });

  it('rejects unknown properties', async () => {
    expect(
      (
        await messages(
          { email: 'a@b.co', password: 'pw', isAdmin: true },
          LoginCredentials,
        )
      ).join(' '),
    ).toMatch(/property isAdmin should not exist/);
  });

  it('requires at least 8 characters for a new password', async () => {
    expect(
      (
        await messages(
          { email: 'a@b.co', password: 'short' },
          RegisterCredentials,
        )
      ).join(' '),
    ).toMatch(/password must be longer than or equal to 8/);
  });

  it('accepts a valid register body', async () => {
    await expect(
      pipe.transform(
        { email: 'New@Example.com', password: 'long-enough-pw' },
        body(RegisterCredentials),
      ),
    ).resolves.toEqual({ email: 'new@example.com', password: 'long-enough-pw' });
  });

  it('never echoes the password back in error messages', async () => {
    const secret = 'x'.repeat(129);
    const result = await messages(
      { email: 'a@b.co', password: secret },
      LoginCredentials,
    );
    expect(result.join(' ')).not.toContain(secret);
  });
});
