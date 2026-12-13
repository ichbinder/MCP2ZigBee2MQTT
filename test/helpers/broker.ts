import { createServer, type AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';

export interface TestBroker {
  url: string;
  port: number;
  /** Publish a JSON payload as a retained message (like Zigbee2MQTT does for bridge topics). */
  publishRetained(topic: string, payload: unknown): Promise<void>;
  /** Publish a non-retained message. */
  publish(topic: string, payload: unknown): Promise<void>;
  /** Collect messages published by clients on topics matching `prefix`. */
  received: Array<{ topic: string; payload: string }>;
  close(): Promise<void>;
}

/**
 * Starts an in-process MQTT broker bound to 127.0.0.1 on a random free port.
 */
export async function startBroker(): Promise<TestBroker> {
  const aedes = await Aedes.createBroker();
  const server = createServer(aedes.handle);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `mqtt://127.0.0.1:${port}`;

  const received: TestBroker['received'] = [];
  aedes.on('publish', (packet, client) => {
    // Only record messages sent by clients (not the broker's own $SYS messages).
    if (client && !packet.topic.startsWith('$SYS')) {
      received.push({ topic: packet.topic, payload: packet.payload.toString() });
    }
  });

  const publisher = await mqtt.connectAsync(url, { clientId: `test-publisher-${port}` });

  const send = async (topic: string, payload: unknown, retain: boolean) => {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await publisher.publishAsync(topic, body, { qos: 1, retain });
  };

  return {
    url,
    port,
    received,
    publishRetained: (topic, payload) => send(topic, payload, true),
    publish: (topic, payload) => send(topic, payload, false),
    async close() {
      await publisher.endAsync();
      await new Promise<void>(resolve => aedes.close(() => resolve()));
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
