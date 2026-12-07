export class ApiError extends Error {
  constructor(status, message, code = 'ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (m, code = 'BAD_REQUEST') => new ApiError(400, m, code);
export const unauthorized = (m = 'Invalid or missing API key') => new ApiError(401, m, 'UNAUTHORIZED');
export const forbidden = (m, code = 'FORBIDDEN') => new ApiError(403, m, code);
export const notFound = (m = 'Not found') => new ApiError(404, m, 'NOT_FOUND');

/** Wraps an async route so a rejected promise reaches the error middleware. */
export const asyncRoute = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
