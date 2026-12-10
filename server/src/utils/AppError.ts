export class AppError extends Error {
    statusCode: number;

    constructor(message: string, statusCode: number, readonly code?: string) {
        super(message);
        this.statusCode = statusCode;
        Error.captureStackTrace(this, this.constructor);
    }
}