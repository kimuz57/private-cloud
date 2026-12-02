import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { AuthError } from '@/lib/auth/guards';

export function jsonOk<T>(data: T, status = 200, extraHeaders?: HeadersInit): NextResponse {
  const headers = new Headers(extraHeaders);
  headers.set('Cache-Control', 'no-store');
  return NextResponse.json(data, { status, headers });
}

export function jsonError(
  status: number,
  code: string,
  message: string,
  extraHeaders?: HeadersInit,
  details?: Record<string, unknown>
): NextResponse {
  const headers = new Headers(extraHeaders);
  headers.set('Cache-Control', 'no-store');
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
    { status, headers }
  );
}

export function handleApiError(err: unknown): NextResponse {
  if (err instanceof AuthError) {
    return jsonError(err.status, err.code, err.message);
  }

  if (err instanceof ZodError) {
    return jsonError(422, 'VALIDATION_ERROR', 'Invalid request payload', undefined, {
      fields: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }

  console.error('[api] unhandled error:', err);
  return jsonError(500, 'INTERNAL_ERROR', 'An unexpected server error occurred');
}
