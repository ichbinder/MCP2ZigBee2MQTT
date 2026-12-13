import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/logger.js';

describe('Logger redaction', () => {
  let output: ReturnType<typeof vi.spyOn>;
  let log: Logger;

  /** Everything printed so far, as one string. */
  const printed = () => output.mock.calls.flat().map(String).join(' ');

  beforeEach(() => {
    output = vi.spyOn(console, 'error').mockImplementation(() => {});
    log = new Logger('debug');
  });

  afterEach(() => {
    output.mockRestore();
  });

  it('redacts broker credentials in a log line', () => {
    log.debug('MQTT Broker: mqtt://u:pw@h');
    expect(output).toHaveBeenCalledWith('[DEBUG]', 'MQTT Broker: mqtt://***@h');
  });

  it('redacts credentials in the message and stack of an Error', () => {
    log.error('MQTT Error:', new Error('connect failed mqtt://u:pw@h'));
    expect(printed()).toContain('connect failed mqtt://***@h');
    expect(printed()).not.toContain('pw@');
  });

  it('keeps the details of an AggregateError such as ECONNREFUSED', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1883'), { code: 'ECONNREFUSED', port: 1883 });
    const error = Object.assign(new AggregateError([refused], ''), { code: 'ECONNREFUSED' });
    log.error('Fatal error:', error);
    expect(printed()).toContain('127.0.0.1:1883');
    expect(printed()).toContain('ECONNREFUSED');
  });

  it('redacts credentials in the cause of an Error and in plain objects', () => {
    log.error('Failed:', new Error('outer', { cause: new Error('inner mqtt://u:pw@h') }));
    log.debug('Options:', { url: 'mqtt://u:pw@h' });
    expect(printed()).toContain('inner mqtt://***@h');
    expect(printed()).not.toContain('pw@');
  });

  it('redacts a registered secret', () => {
    log.addSecret('topsecret-key');
    log.info('key=topsecret-key');
    expect(output).toHaveBeenCalledWith('[INFO]', 'key=***');
  });

  it('ignores an empty secret', () => {
    log.addSecret('');
    log.addSecret(undefined);
    log.info('hello');
    expect(output).toHaveBeenCalledWith('[INFO]', 'hello');
  });

  it('redacts startup output too', () => {
    log.startup('broker mqtt://u:pw@h');
    expect(output).toHaveBeenCalledWith('broker mqtt://***@h');
  });
});
