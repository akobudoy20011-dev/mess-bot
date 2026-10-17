"use strict";

const fca = require("ws3-fca");

function isRejectedSession(error) {
  const message = String(error?.error || error?.message || error || "");
  return /checkpoint|login required|invalid cookie|cookie.*invalid|session.*expired|not logged in|authentication failed|two.factor|approvals/i.test(message);
}

/**
 * Creates a separate ws3-fca login and MQTT listener for one account.
 * This connector deliberately emits raw events; account-aware business
 * handling must be supplied by the host through MultiAccountManager.onMessage.
 */
function createFcaConnector({ logger = console, loginOptions = {} } = {}) {
  return ({ account, session, onEvent, onState }) => new Promise((resolve, reject) => {
    let settled = false;
    let apiRef = null;
    let closed = false;

    const fail = (error) => {
      if (settled) {
        onState?.(isRejectedSession(error) ? "session_rejected" : "disconnected", error);
        return;
      }
      settled = true;
      const wrapped = error instanceof Error ? error : new Error(String(error || "Messenger login failed."));
      if (isRejectedSession(wrapped)) wrapped.code = "SESSION_REJECTED";
      reject(wrapped);
    };

    try {
      fca.login(session, {
        online: true,
        updatePresence: true,
        selfListen: true,
        randomUserAgent: false,
        ...loginOptions,
      }, (error, api) => {
        if (error || !api) {
          fail(error || new Error("ws3-fca returned no API instance."));
          return;
        }
        if (closed) {
          try { api.logout?.(); } catch {}
          return;
        }

        apiRef = api;
        try {
          api.setOptions?.({ listenEvents: true, selfListen: true });
          api.listenMqtt((listenError, event) => {
            if (closed) return;
            if (listenError) {
              logger.warn?.("[MULTI-ACCOUNT] Listener issue for account " + account.id + ":", listenError?.message || listenError);
              onState?.("disconnected", listenError);
              return;
            }
            if (event && typeof event === "object") onEvent?.(event);
          });
          settled = true;
          resolve({
            api,
            close: async () => {
              closed = true;
              try { api.stopListenMqtt?.(); } catch {}
              try { api.logout?.(); } catch {}
            },
          });
        } catch (listenError) {
          fail(listenError);
        }
      });
    } catch (error) {
      fail(error);
    }
  });
}

module.exports = { createFcaConnector, isRejectedSession };
