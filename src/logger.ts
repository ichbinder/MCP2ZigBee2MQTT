import { inspect } from 'node:util';
import { MIN_SECRET_LENGTH, redactSecrets } from './redact.js';

/**
 * Simple logger with configurable log levels
 * Uses stderr to not interfere with MCP stdio communication.
 * Every line is redacted: URL credentials and registered secrets never reach the output.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  silent: 999,
};

export class Logger {
  private level: LogLevel;
  private secrets: string[] = [];

  constructor(level: LogLevel = 'info') {
    this.level = level;
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  /** Registers a value (password, API key) that must never appear in the output. */
  addSecret(secret: string | undefined): void {
    if (secret && secret.length >= MIN_SECRET_LENGTH && !this.secrets.includes(secret)) {
      this.secrets.push(secret);
    }
  }

  private format(args: any[]): any[] {
    return args.map(arg => {
      // Everything else is printed the way console.error would (Errors with code, cause and
      // AggregateError entries, objects), but redacted.
      const text = typeof arg === 'string' ? arg : inspect(arg, { depth: 4 });
      return redactSecrets(text, this.secrets);
    });
  }

  private shouldLog(level: LogLevel): boolean {
    return LOG_LEVELS[level] >= LOG_LEVELS[this.level];
  }

  debug(...args: any[]): void {
    if (this.shouldLog('debug')) {
      console.error('[DEBUG]', ...this.format(args));
    }
  }

  info(...args: any[]): void {
    if (this.shouldLog('info')) {
      console.error('[INFO]', ...this.format(args));
    }
  }

  warn(...args: any[]): void {
    if (this.shouldLog('warn')) {
      console.error('[WARN]', ...this.format(args));
    }
  }

  error(...args: any[]): void {
    if (this.shouldLog('error')) {
      console.error('[ERROR]', ...this.format(args));
    }
  }

  // Minimal startup info (always except when silent)
  startup(...args: any[]): void {
    if (this.level !== 'silent') {
      console.error(...this.format(args));
    }
  }
}

// Singleton instance
const logLevel = (process.env.LOG_LEVEL?.toLowerCase() as LogLevel) || 'error';
export const logger = new Logger(logLevel);
