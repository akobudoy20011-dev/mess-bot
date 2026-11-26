"use strict";

function createDashboardSseClients() {
  const clients = new Map();
  function remove(response) {
    const timer = clients.get(response);
    if (timer) clearInterval(timer);
    clients.delete(response);
  }
  function add(response, heartbeatTimer) {
    if (!response || typeof response.write !== "function") return false;
    remove(response);
    clients.set(response, heartbeatTimer || null);
    return true;
  }
  function broadcast(payload) {
    for (const response of clients.keys()) {
      try { response.write(payload); } catch { remove(response); }
    }
  }
  function closeAll() {
    for (const [response, timer] of clients) {
      if (timer) clearInterval(timer);
      clients.delete(response);
      try { response.end(); } catch {}
    }
  }
  return { add, remove, broadcast, closeAll, get size() { return clients.size; } };
}
module.exports = { createDashboardSseClients };
