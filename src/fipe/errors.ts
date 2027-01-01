export class FipeUnavailableError extends Error {
  constructor(reason: string) {
    super(`FIPE unavailable after retries: ${reason}`);
  }
}
