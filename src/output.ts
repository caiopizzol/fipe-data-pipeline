import { format } from "node:util";

export function writeOutput(message: string): void {
  process.stdout.write(`${message}\n`);
}

export function writeError(message: string, ...details: unknown[]): void {
  process.stderr.write(`${format("%s", message, ...details)}\n`);
}
