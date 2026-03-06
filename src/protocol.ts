// ── Actions ──────────────────────────────────────────────────────────

export type Action =
  | "screenshot"
  | "click"
  | "type"
  | "navigate"
  | "evaluate"
  | "get_dom"
  | "scroll"
  | "wait"
  | "tabs";

// ── Agent → Server → Extension ──────────────────────────────────────

export type Command = {
  id: string;
  sessionId: string;
  action: Action;
  params: Record<string, unknown>;
};

// ── Extension → Server → Agent ──────────────────────────────────────

export type CommandResult = {
  id: string;
  sessionId: string;
  success: boolean;
  data?: unknown;
  error?: string;
};

// ── Session events (Extension → Server → Agent) ─────────────────────

export type SessionEvent = {
  type: "tab_activated" | "tab_deactivated" | "tab_updated" | "tab_closed";
  sessionId: string;
  tab: { id: number; url: string; title: string };
};

// ── Tab info ─────────────────────────────────────────────────────────

export type TabInfo = {
  sessionId: string;
  tabId: number;
  url: string;
  title: string;
};

// ── Room ─────────────────────────────────────────────────────────────

export type RoomInfo = {
  roomId: string;
  url: string;
  created: string;
  hasAgent: boolean;
  hasExtension: boolean;
  sessions: TabInfo[];
};

// ── Wire messages ────────────────────────────────────────────────────

export type ExtensionMessage = CommandResult | SessionEvent;
export type AgentMessage = Command;

export type ServerToClient = CommandResult | SessionEvent | { type: "sessions"; sessions: TabInfo[] } | { type: "connected"; roomId: string };
export type ClientToServer = Command;
