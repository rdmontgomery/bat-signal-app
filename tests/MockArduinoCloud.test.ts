import { assert, assertEquals, assertStrictEquals } from "@std/assert";
import {
  MockArduinoIoTCloud,
  type MockCloudClient,
} from "../MockArduinoCloud.ts";

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connect(
  overrides: Partial<Parameters<typeof MockArduinoIoTCloud.connect>[0]> = {},
): Promise<{
  client: MockCloudClient;
  events: { connected: number; disconnect: number; offline: number };
}> {
  const events = { connected: 0, disconnect: 0, offline: 0 };
  const client = await MockArduinoIoTCloud.connect({
    deviceId: "test-device",
    secretKey: "test-secret",
    deviceResponseDelay: 20,
    onConnected: () => events.connected++,
    onDisconnect: () => events.disconnect++,
    onOffline: () => events.offline++,
    ...overrides,
  });
  return { client, events };
}

Deno.test("connect resolves and fires onConnected", async () => {
  const { events } = await connect();
  assertEquals(events.connected, 1);
  assertEquals(events.offline, 0);
});

Deno.test("connect throws when simulateOffline=true at connect time", async () => {
  let threw = false;
  try {
    await connect({ simulateOffline: true });
  } catch (err) {
    threw = true;
    assert(err instanceof Error);
    assert(err.message.includes("offline"));
  }
  assert(threw, "expected connect() to throw when device starts offline");
});

Deno.test("sendProperty(bat_signal=true) triggers ack via did_bat_signal_turn_on", async () => {
  const { client } = await connect({ deviceResponseDelay: 10 });

  const ackValues: boolean[] = [];
  client.onPropertyValue("did_bat_signal_turn_on", (v) => ackValues.push(v));

  client.sendProperty("bat_signal", true);
  // ack callback fires asynchronously after deviceResponseDelay
  assertEquals(ackValues, [], "ack must not fire synchronously");

  await waitMs(40);
  assertEquals(ackValues, [true], "ack should fire exactly once with true");
});

Deno.test("setOffline(true) makes sendProperty drop silently (no ack)", async () => {
  const { client } = await connect({ deviceResponseDelay: 10 });

  const ackValues: boolean[] = [];
  client.onPropertyValue("did_bat_signal_turn_on", (v) => ackValues.push(v));

  client.setOffline(true);
  client.sendProperty("bat_signal", true);

  await waitMs(40);
  assertEquals(
    ackValues,
    [],
    "ack callback must not fire while device is offline",
  );
});

Deno.test("setOffline(false) restores delivery; onConnected fires again", async () => {
  const { client, events } = await connect({ deviceResponseDelay: 10 });
  assertEquals(events.connected, 1);

  client.setOffline(true);
  assertEquals(events.offline, 1);

  client.setOffline(false);
  assertEquals(events.connected, 2, "onConnected should fire on reconnect");

  const ackValues: boolean[] = [];
  client.onPropertyValue("did_bat_signal_turn_on", (v) => ackValues.push(v));
  client.sendProperty("bat_signal", true);
  await waitMs(40);
  assertEquals(ackValues, [true]);
});

Deno.test("simulateSensorTrigger fires someone_is_coming subscriber", async () => {
  const { client } = await connect();

  const seen: boolean[] = [];
  client.onPropertyValue("someone_is_coming", (v) => seen.push(v));

  client.simulateSensorTrigger(true);
  client.simulateSensorTrigger(false);

  assertEquals(
    seen,
    [true, false],
    "sensor trigger should invoke subscriber synchronously in order",
  );
});

Deno.test("acknowledgement reset round-trip: server-side sendProperty(did_bat_signal_turn_on=false) fires subscriber", async () => {
  const { client } = await connect({ deviceResponseDelay: 20 });

  const ackValues: boolean[] = [];
  client.onPropertyValue("did_bat_signal_turn_on", (v) => ackValues.push(v));

  // First, drive the cloud var to true via the normal ack path
  client.sendProperty("bat_signal", true);
  await waitMs(40);
  assertStrictEquals(ackValues.at(-1), true);

  // Now the "server" resets the flag back to false
  client.sendProperty("did_bat_signal_turn_on", false);
  await waitMs(30);
  assertEquals(
    ackValues,
    [true, false],
    "reset round-trip must produce a [true, false] sequence",
  );
});
