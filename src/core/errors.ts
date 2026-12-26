/** An expected problem with a clear message. Printed without a stack trace. */
export class UserError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = 'UserError';
  }
}

export class UsageError extends UserError {
  constructor(message: string, hint?: string) {
    super(message, hint, 2);
    this.name = 'UsageError';
  }
}

export class AbortedError extends UserError {
  constructor() {
    super('Stopped.', undefined, 130);
    this.name = 'AbortedError';
  }
}
