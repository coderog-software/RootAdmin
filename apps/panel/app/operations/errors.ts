/** A request the engine refused. Maps to an HTTP status in the exception handler. */
export class OperationError extends Error {
  constructor(
    public code: 'unknown_operation' | 'forbidden' | 'conflict' | 'not_found' | 'invalid_state',
    message: string
  ) {
    super(message)
  }

  get status() {
    return {
      unknown_operation: 404,
      not_found: 404,
      forbidden: 403,
      conflict: 409,
      invalid_state: 409,
    }[this.code]
  }
}
