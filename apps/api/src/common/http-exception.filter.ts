import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import type { ApiResponse } from '@fmkal/shared';

interface StructuredErrorBody {
  readonly code?: string;
  readonly messageKey?: string;
  readonly message?: string | string[];
  readonly details?: Record<string, unknown>;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let messageKey = 'common.errorGeneric';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const raw = exception.getResponse();

      if (typeof raw === 'object' && raw !== null) {
        const body = raw as StructuredErrorBody;
        if (typeof body.code === 'string') {
          code = body.code;
        } else {
          code = `HTTP_${status}`;
        }
        if (typeof body.messageKey === 'string') {
          messageKey = body.messageKey;
        } else if (status === HttpStatus.UNAUTHORIZED) {
          messageKey = 'errors.unauthorized';
        } else if (status === HttpStatus.FORBIDDEN) {
          messageKey = 'errors.forbidden';
        }
        if (body.details) {
          details = body.details;
        } else if (Array.isArray(body.message)) {
          details = { validation: body.message };
        }
      } else if (typeof raw === 'string') {
        code = `HTTP_${status}`;
        details = { message: raw };
      }
    }

    const payload: ApiResponse<never> = {
      success: false,
      error: {
        code,
        messageKey,
        ...(details ? { details } : {}),
      },
      timestamp: new Date().toISOString(),
    };

    response.status(status).json(payload);
  }
}
