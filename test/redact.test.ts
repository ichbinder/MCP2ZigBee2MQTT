import { describe, expect, it } from 'vitest';
import { redactSecrets, redactUrlCredentials } from '../src/redact.js';

describe('redactUrlCredentials', () => {
  it('replaces user and password in a broker URL', () => {
    expect(redactUrlCredentials('mqtt://user:secret@broker:1883')).toBe('mqtt://***@broker:1883');
  });

  it('removes the whole userinfo when the password contains @ or :', () => {
    expect(redactUrlCredentials('wss://user:p@ss:w@broker/mqtt')).toBe('wss://***@broker/mqtt');
  });

  it('replaces a user name without password', () => {
    expect(redactUrlCredentials('mqtt://user@broker')).toBe('mqtt://***@broker');
  });

  it('leaves URLs without credentials untouched', () => {
    expect(redactUrlCredentials('Connecting to mqtt://localhost:1883')).toBe('Connecting to mqtt://localhost:1883');
    expect(redactUrlCredentials('https://www.zigbee2mqtt.io/devices/X.html')).toBe('https://www.zigbee2mqtt.io/devices/X.html');
  });

  it('stays fast on long input without a credentials URL', () => {
    for (const text of ['x'.repeat(100_000), 'mqtt://' + 'x'.repeat(100_000)]) {
      const start = performance.now();
      redactUrlCredentials(text);
      expect(performance.now() - start, text.slice(0, 10)).toBeLessThan(100);
    }
  });

  it('redacts every URL in a text', () => {
    expect(redactUrlCredentials('a mqtt://u:p@h1 and mqtts://v:q@h2')).toBe('a mqtt://***@h1 and mqtts://***@h2');
  });
});

describe('redactSecrets', () => {
  it('replaces a registered secret anywhere in the text', () => {
    expect(redactSecrets('auth failed for hunter22', ['hunter22'])).toBe('auth failed for ***');
  });

  it('ignores empty and very short secrets', () => {
    expect(redactSecrets('abc', ['', 'a'])).toBe('abc');
  });

  it('also redacts URL credentials', () => {
    expect(redactSecrets('mqtt://u:pw@h', [])).toBe('mqtt://***@h');
  });
});
