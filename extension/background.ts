import { dispatch } from "./cdp.ts";

// ── Config ───────────────────────────────────────────────────────────

const RECONNECT_INTERVAL = 3_000;
const KEEPALIVE_INTERVAL = 20_000;

// ── State ────────────────────────────────────────────────────────────

// sessionId → tabId mapping
const activeSessions = new Map<string, number>();
// tabId → sessionId reverse mapping
const tabToSession = new Map<number, string>();

let ws: WebSocket | null = null;
let serverUrl: string | null = null;
let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

// ── WebSocket connection ─────────────────────────────────────────────

export function connect(url: string) {
  disconnect();
  serverUrl = url;
  chrome.storage.local.set({ serverUrl: url });
  doConnect(url);
}

export function disconnect() {
  serverUrl = null;
  chrome.storage.local.remove("serverUrl");
  stopKeepalive();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.onclose = null; // prevent reconnect
    ws.close();
    ws = null;
  }
}

function doConnect(url: string) {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  console.log(`[sidecar] connecting to ${url}...`);
  ws = new WebSocket(url);

  ws.onopen = () => {
    console.log("[sidecar] connected");
    // Re-announce active sessions
    for (const [sessionId, tabId] of activeSessions) {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          activeSessions.delete(sessionId);
          tabToSession.delete(tabId);
          return;
        }
        send({
          type: "tab_activated",
          sessionId,
          tab: { id: tabId, url: tab.url ?? "", title: tab.title ?? "" },
        });
      });
    }
    startKeepalive();
  };

  ws.onmessage = async (event) => {
    let msg: any;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    // Handle commands from server
    if (msg.id && msg.action) {
      await handleCommand(msg);
    }
  };

  ws.onclose = () => {
    console.log("[sidecar] disconnected");
    ws = null;
    stopKeepalive();
    // Only reconnect if we still have a serverUrl (not manually disconnected)
    if (serverUrl) scheduleReconnect();
  };

  ws.onerror = () => {
    ws?.close();
  };
}

function scheduleReconnect() {
  if (reconnectTimer || !serverUrl) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (serverUrl) doConnect(serverUrl);
  }, RECONNECT_INTERVAL);
}

function startKeepalive() {
  stopKeepalive();
  keepaliveTimer = setInterval(() => {
    send({ type: "ping" });
  }, KEEPALIVE_INTERVAL);
}

function stopKeepalive() {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
}

function send(msg: object) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

// ── Command handling ─────────────────────────────────────────────────

async function handleCommand(msg: any) {
  const { id, sessionId, action, params } = msg;

  if (action === "tabs") {
    const tabs: any[] = [];
    for (const [sid, tabId] of activeSessions) {
      try {
        const tab = await chrome.tabs.get(tabId);
        tabs.push({ sessionId: sid, tabId, url: tab.url ?? "", title: tab.title ?? "" });
      } catch {
        activeSessions.delete(sid);
        tabToSession.delete(tabId);
      }
    }
    send({ id, sessionId: "", success: true, data: { tabs } });
    return;
  }

  const tabId = activeSessions.get(sessionId);
  if (tabId === undefined) {
    send({ id, sessionId, success: false, error: `No active session: ${sessionId}` });
    return;
  }

  try {
    const result = await dispatch(tabId, action, params ?? {});
    send({ id, sessionId, success: true, data: result });
  } catch (err: any) {
    send({ id, sessionId, success: false, error: err.message ?? String(err) });
  }
}

// ── Tab activation ───────────────────────────────────────────────────

export function activateTab(tabId: number, tab: chrome.tabs.Tab) {
  const sessionId = crypto.randomUUID();

  chrome.debugger.attach({ tabId }, "1.3", () => {
    if (chrome.runtime.lastError) {
      console.error("[sidecar] attach failed:", chrome.runtime.lastError.message);
      return;
    }

    activeSessions.set(sessionId, tabId);
    tabToSession.set(tabId, sessionId);

    chrome.debugger.sendCommand({ tabId }, "Page.enable");
    chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    chrome.debugger.sendCommand({ tabId }, "Runtime.enable");
    chrome.debugger.sendCommand({ tabId }, "Network.enable");

    console.log(`[sidecar] activated tab ${tabId} as session ${sessionId}`);

    send({
      type: "tab_activated",
      sessionId,
      tab: { id: tabId, url: tab.url ?? "", title: tab.title ?? "" },
    });

    chrome.action.setBadgeText({ tabId, text: "ON" });
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#4285f4" });
    saveState();
  });
}

export function deactivateTab(tabId: number, sessionId: string) {
  chrome.debugger.detach({ tabId }, () => {
    if (chrome.runtime.lastError) {
      // Might already be detached
    }
    activeSessions.delete(sessionId);
    tabToSession.delete(tabId);

    console.log(`[sidecar] deactivated tab ${tabId}`);

    send({
      type: "tab_deactivated",
      sessionId,
      tab: { id: tabId, url: "", title: "" },
    });

    chrome.action.setBadgeText({ tabId, text: "" });
    saveState();
  });
}

export function isTabActivated(tabId: number): boolean {
  return tabToSession.has(tabId);
}

export function isConnected(): boolean {
  return ws?.readyState === WebSocket.OPEN;
}

export function getServerUrl(): string | null {
  return serverUrl;
}

// ── Listen for debugger detach ───────────────────────────────────────

chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (!tabId) return;

  const sessionId = tabToSession.get(tabId);
  if (!sessionId) return;

  activeSessions.delete(sessionId);
  tabToSession.delete(tabId);
  console.log(`[sidecar] debugger detached from tab ${tabId}: ${reason}`);

  send({
    type: "tab_deactivated",
    sessionId,
    tab: { id: tabId, url: "", title: "" },
  });

  chrome.action.setBadgeText({ tabId, text: "" });
  saveState();
});

// ── Listen for tab updates ───────────────────────────────────────────

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const sessionId = tabToSession.get(tabId);
  if (!sessionId) return;

  if (changeInfo.url || changeInfo.title) {
    send({
      type: "tab_updated",
      sessionId,
      tab: { id: tabId, url: tab.url ?? "", title: tab.title ?? "" },
    });
  }
});

// ── Listen for tab close ─────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  const sessionId = tabToSession.get(tabId);
  if (!sessionId) return;

  activeSessions.delete(sessionId);
  tabToSession.delete(tabId);

  send({
    type: "tab_closed",
    sessionId,
    tab: { id: tabId, url: "", title: "" },
  });
  saveState();
});

// ── Persist state ────────────────────────────────────────────────────

function saveState() {
  const data: Record<string, number> = {};
  for (const [sessionId, tabId] of activeSessions) {
    data[sessionId] = tabId;
  }
  chrome.storage.local.set({ sessions: data });
}

async function restoreState() {
  const result = await chrome.storage.local.get(["sessions", "serverUrl"]);

  // Restore sessions
  const sessions = result.sessions as Record<string, number> | undefined;
  if (sessions) {
    for (const [sessionId, tabId] of Object.entries(sessions)) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab) {
          activeSessions.set(sessionId, tabId);
          tabToSession.set(tabId, sessionId);
          chrome.action.setBadgeText({ tabId, text: "ON" });
          chrome.action.setBadgeBackgroundColor({ tabId, color: "#4285f4" });
        }
      } catch {
        // Tab no longer exists
      }
    }
  }

  // Restore server URL and reconnect
  if (result.serverUrl) {
    serverUrl = result.serverUrl;
    doConnect(serverUrl);
  }
}

// ── Message from popup ───────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "connect" && msg.url) {
    connect(msg.url);
    sendResponse({ ok: true });
  } else if (msg.type === "disconnect") {
    disconnect();
    sendResponse({ ok: true });
  } else if (msg.type === "toggle_tab" && msg.tabId) {
    const tabId = msg.tabId;
    const existingSession = tabToSession.get(tabId);
    if (existingSession) {
      deactivateTab(tabId, existingSession);
    } else {
      chrome.tabs.get(tabId, (tab) => {
        if (tab) activateTab(tabId, tab);
      });
    }
    sendResponse({ ok: true });
  } else if (msg.type === "get_status") {
    sendResponse({
      connected: isConnected(),
      serverUrl: getServerUrl(),
      tabActivated: msg.tabId ? isTabActivated(msg.tabId) : false,
    });
  }
  return true;
});

// ── Init ─────────────────────────────────────────────────────────────

restoreState();
