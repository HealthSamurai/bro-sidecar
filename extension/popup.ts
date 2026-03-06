const dot = document.getElementById("dot") as HTMLDivElement;
const statusText = document.getElementById("status-text") as HTMLSpanElement;
const connectionSection = document.getElementById("connection-section") as HTMLDivElement;
const connectedSection = document.getElementById("connected-section") as HTMLDivElement;
const urlInput = document.getElementById("url-input") as HTMLInputElement;
const connectBtn = document.getElementById("connect-btn") as HTMLButtonElement;
const disconnectBtn = document.getElementById("disconnect-btn") as HTMLButtonElement;
const serverHost = document.getElementById("server-host") as HTMLSpanElement;
const toggleBtn = document.getElementById("toggle-btn") as HTMLButtonElement;
const sessionsList = document.getElementById("sessions-list") as HTMLDivElement;

let currentTabId: number | null = null;
let isTabActive = false;

// ── Init ─────────────────────────────────────────────────────────────

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) currentTabId = tab.id;

  connectBtn.addEventListener("click", handleConnect);
  disconnectBtn.addEventListener("click", handleDisconnect);
  toggleBtn.addEventListener("click", handleToggle);
  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleConnect();
  });

  // Load saved URL into input
  const stored = await chrome.storage.local.get("serverUrl");
  if (stored.serverUrl) urlInput.value = stored.serverUrl;

  await refresh();
}

// ── Refresh UI from background state ─────────────────────────────────

async function refresh() {
  const status = await sendMessage({ type: "get_status", tabId: currentTabId });

  if (status.connected) {
    showConnected(status.serverUrl);
    isTabActive = status.tabActivated;
  } else {
    showDisconnected();
    isTabActive = false;
  }

  updateToggleBtn();
  await updateSessions();
}

function showConnected(url: string | null) {
  dot.className = "dot connected";
  statusText.textContent = "Connected";
  connectionSection.classList.add("hidden");
  connectedSection.classList.remove("hidden");

  if (url) {
    try {
      const parsed = new URL(url.replace(/^ws/, "http"));
      serverHost.textContent = parsed.host + parsed.pathname;
    } catch {
      serverHost.textContent = url;
    }
  }
}

function showDisconnected() {
  dot.className = "dot disconnected";
  statusText.textContent = "Not connected";
  connectionSection.classList.remove("hidden");
  connectedSection.classList.add("hidden");
}

function updateToggleBtn() {
  if (!currentTabId) {
    toggleBtn.disabled = true;
    toggleBtn.textContent = "No tab selected";
    toggleBtn.className = "btn";
    return;
  }

  toggleBtn.disabled = false;
  if (isTabActive) {
    toggleBtn.textContent = "Deactivate Tab";
    toggleBtn.className = "btn btn-deactivate";
  } else {
    toggleBtn.textContent = "Activate Current Tab";
    toggleBtn.className = "btn btn-activate";
  }
}

// ── Connect ──────────────────────────────────────────────────────────

async function handleConnect() {
  const url = urlInput.value.trim();
  if (!url) return;

  connectBtn.disabled = true;
  connectBtn.textContent = "Connecting...";

  await sendMessage({ type: "connect", url });

  // Wait a moment for WS to connect
  setTimeout(async () => {
    connectBtn.disabled = false;
    connectBtn.textContent = "Connect";
    await refresh();
  }, 1000);
}

async function handleDisconnect() {
  await sendMessage({ type: "disconnect" });
  await refresh();
}

// ── Toggle tab ───────────────────────────────────────────────────────

async function handleToggle() {
  if (!currentTabId) return;

  await sendMessage({ type: "toggle_tab", tabId: currentTabId });

  setTimeout(async () => {
    isTabActive = !isTabActive;
    updateToggleBtn();
    await updateSessions();
  }, 500);
}

// ── Sessions list ────────────────────────────────────────────────────

async function updateSessions() {
  const result = await chrome.storage.local.get("sessions");
  const sessions = result.sessions as Record<string, number> | undefined;

  if (!sessions || Object.keys(sessions).length === 0) {
    sessionsList.innerHTML = '<div class="empty">No active tabs</div>';
    return;
  }

  const items: string[] = [];
  for (const [sessionId, tabId] of Object.entries(sessions)) {
    try {
      const tab = await chrome.tabs.get(tabId);
      items.push(`
        <div class="session-item">
          <div class="title">${esc(tab.title ?? "Untitled")}</div>
          <div class="url">${esc(tab.url ?? "")}</div>
        </div>
      `);
    } catch {
      items.push(`
        <div class="session-item">
          <div class="title">Tab ${tabId} (closed)</div>
          <div class="url">${sessionId.slice(0, 8)}...</div>
        </div>
      `);
    }
  }

  sessionsList.innerHTML = items.join("");
}

// ── Helpers ──────────────────────────────────────────────────────────

function sendMessage(msg: any): Promise<any> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (response) => {
      resolve(response ?? {});
    });
  });
}

function esc(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── Start ────────────────────────────────────────────────────────────

init();
