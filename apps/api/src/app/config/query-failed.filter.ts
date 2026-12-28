import { ArgumentsHost, Catch, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { QueryFailedError } from 'typeorm';

/**
 * Answers unhandled database errors with the usual bare `500`, and logs them
 * without their values.
 *
 * Nest's default handler logs the whole error object. For a `QueryFailedError`
 * that includes the query parameters and Postgres' "Failing row contains (...)"
 * detail, i.e. password and refresh-token hashes.
 */
@Catch(QueryFailedError)
export class QueryFailedFilter extends BaseExceptionFilter {
  private readonly queryLogger = new Logger(QueryFailedFilter.name);

  override catch(exception: QueryFailedError, host: ArgumentsHost): void {
    const { code } = exception.driverError as { code?: string };
    // `query` holds only placeholders ($1, $2); `parameters` and `detail`,
    // which hold the values, are left out.
    this.queryLogger.error(
      `Query failed (${code ?? 'no code'}): ${exception.query}`,
      exception.stack,
    );

    const response = host.switchToHttp().getResponse();
    const adapter = this.applicationRef ?? this.httpAdapterHost?.httpAdapter;
    if (!adapter) {
      return;
    }
    if (adapter.isHeadersSent(response)) {
      adapter.end(response);
      return;
    }
    adapter.reply(
      response,
      {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Internal server error',
      },
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }
}
