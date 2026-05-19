import { assert, assertEquals } from "@std/assert";
import BatSignalEmulator from "../BatSignalEmulator.ts";

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Listens on the 'bat-signal' BroadcastChannel for the duration of `fn`,
 * then closes the channel and returns the messages received.
 */
async function captureBroadcasts<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; messages: unknown[] }> {
  const channel = new BroadcastChannel("bat-signal");
  const messages: unknown[] = [];
  channel.addEventListener("message", (e) => {
    messages.push((e as MessageEvent).data);
  });
  try {
    const result = await fn();
    // Let any pending BroadcastChannel deliveries flush.
    await waitMs(10);
    return { result, messages };
  } finally {
    channel.close();
  }
}

// The emulator opens a BroadcastChannel in its constructor that is intended
// to live for the process lifetime (in production it's owned by the server
// singleton). It has no close() method, so we tell Deno's test runner not to
// flag the channel as a leak. The tests in this file each construct a fresh
// emulator and rely on process teardown to release the resource.
const testOpts = { sanitizeResources: false, sanitizeOps: false };

Deno.test("on() sends to cloud but does NOT flip local state until ack fires", testOpts, async () => {
  const emu = new BatSignalEmulator({ deviceResponseDelay: 30 });
  await emu.connect();

  assertEquals(emu.isOn(), false, "starts off");

  emu.on();
  // Ack hasn't fired yet — local state must still be false
  assertEquals(
    emu.isOn(),
    false,
    "on() must not optimistically flip local state",
  );

  // Wait past the device response delay for the ack callback to land
  await waitMs(80);
  assertEquals(
    emu.isOn(),
    true,
    "isOn() should be true once the device ack callback has fired",
  );

  const status = emu.getConnectionStatus();
  // The ack flag is reset back to false after the emulator processes it.
  assertEquals(
    status.did_bat_signal_turn_on,
    false,
    "ack flag should be reset to false after the round-trip",
  );
});

Deno.test("setOffline(true) marks the emulator disconnected; on() throws", testOpts, async () => {
  const emu = new BatSignalEmulator({ deviceResponseDelay: 20 });
  await emu.connect();
  assertEquals(emu.getConnectionStatus().isConnected, true);

  emu.setOffline(true);
  assertEquals(
    emu.getConnectionStatus().isConnected,
    false,
    "setOffline(true) should flip isConnected via the onOffline callback",
  );

  let threw = false;
  try {
    emu.on();
  } catch (err) {
    threw = true;
    assert(err instanceof Error);
  }
  assert(threw, "on() must throw while the device is offline");

  await waitMs(40);
  assertEquals(
    emu.isOn(),
    false,
    "local state must remain false because the device never acknowledged",
  );
});

Deno.test("simulateSensorTrigger flips someone_is_coming and broadcasts", testOpts, async () => {
  const emu = new BatSignalEmulator({ deviceResponseDelay: 10 });
  await emu.connect();

  assertEquals(emu.isSomeoneComing(), false);

  const { messages } = await captureBroadcasts(async () => {
    emu.simulateSensorTrigger(true);
    await waitMs(10);
  });

  assertEquals(emu.isSomeoneComing(), true);
  assert(
    messages.includes("CHANGED"),
    "expected a CHANGED broadcast after sensor trigger",
  );

  emu.simulateSensorTrigger(false);
  await waitMs(10);
  assertEquals(emu.isSomeoneComing(), false);
});

Deno.test("ack round-trip resets did_bat_signal_turn_on to false", testOpts, async () => {
  const emu = new BatSignalEmulator({ deviceResponseDelay: 15 });
  await emu.connect();

  emu.on();
  await waitMs(60);

  const status = emu.getConnectionStatus();
  assertEquals(status.bat_signal, true);
  assertEquals(
    status.did_bat_signal_turn_on,
    false,
    "ack flag must be reset so the next request can be acknowledged",
  );
});

Deno.test("on() before connect() throws (not connected)", testOpts, () => {
  const emu = new BatSignalEmulator();
  let threw = false;
  try {
    emu.on();
  } catch (err) {
    threw = true;
    assert(err instanceof Error);
    assert(err.message.toLowerCase().includes("not connected"));
  }
  assert(threw, "on() must throw before connect()");
});
