import { HttpException } from '@nestjs/common';

export interface Serialized<T, K extends number = number> {
  message: string;
  status: K;
  success: boolean;
  data: T;
}

export function SerializeHttpResponse<T, K extends number = number>(
  data: T,
  status: K,
  message: string,
): Serialized<T, K> {
  return { message, status, success: true, data };
}

export function SerializeHttpError<T, K extends number = number>(
  data: T,
  status: K,
  message: string,
): never {
  throw new HttpException({ message, status, success: false, data }, status);
}

// Type aliases for common response types
export type SuccessResponse<T> = Serialized<T, 200 | 201 | 202>;
export type ErrorResponse = Serialized<null, 400 | 401 | 403 | 404 | 500>;
export interface HttpResponse<T, S = number> {
  message: string;
  status: S;
  success: boolean;
  data: T;
}
