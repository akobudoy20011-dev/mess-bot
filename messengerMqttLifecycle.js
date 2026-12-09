"use strict";

/**
 * Stop the current ws3-fca MQTT transport without logging out or replacing the
 * Messenger session. ws3-fca 3.5.2 exposes the underlying mqtt.js client on
 * api.ctx.mqttClient, but may not return a listener disposer or expose the
 * older stopListenMqtt API method.
 */
function stopMqttListener({ api, rawApi, stopHandle } = {}) {
  const raw = rawApi || api?.__eclipseTrafficRawApi || api;
  if (typeof stopHandle === "function") {
    stopHandle();
    return { detached: true, method: "listener-handle" };
  }
  if (typeof api?.stopListenMqtt === "function") {
    api.stopListenMqtt();
    return { detached: true, method: "api.stopListenMqtt" };
  }
  if (typeof raw?.stopListenMqtt === "function") {
    raw.stopListenMqtt();
    return { detached: true, method: "raw-api.stopListenMqtt" };
  }
  const client = raw?.ctx?.mqttClient;
  if (typeof client?.end === "function") {
    // mqtt.js Client.end(force) closes the socket and releases its timers.
    // Force is appropriate here because the owning runtime is already
    // invalidating the listener generation and will reconnect with a new one.
    client.end(true);
    return { detached: true, method: "mqtt-client.end" };
  }
  if (!api && !raw) return { detached: true, method: "no-active-listener" };
  throw new Error("The active Messenger API did not expose an MQTT stop handle or client.");
}

module.exports = { stopMqttListener };
