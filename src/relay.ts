import type { ServerWebSocket } from "bun";
import type { Command, CommandResult, SessionEvent, TabInfo, RoomInfo } from "./protocol.ts";

// ── Types ────────────────────────────────────────────────────────────

export type WsData = { role: "agent" | "extension"; roomId: string };

type Room = {
  roomId: string;
  created: Date;
  agentWs: ServerWebSocket<WsData> | null;
  extensionWs: ServerWebSocket<WsData> | null;
  sessions: Map<string, TabInfo>;
  pendingCommands: Map<string, { timer: ReturnType<typeof setTimeout> }>;
  timeout: ReturnType<typeof setTimeout> | null;
};

// ── State ────────────────────────────────────────────────────────────

const rooms = new Map<string, Room>();

const COMMAND_TIMEOUT = 30_000;
const ROOM_TIMEOUT = 5 * 60_000; // 5 min without any connection

// ── Room management ──────────────────────────────────────────────────

export function createRoom(baseUrl: string): RoomInfo {
  const roomId = crypto.randomUUID().slice(0, 8);
  const room: Room = {
    roomId,
    created: new Date(),
    agentWs: null,
    extensionWs: null,
    sessions: new Map(),
    pendingCommands: new Map(),
    timeout: null,
  };

  room.timeout = setTimeout(() => destroyRoom(roomId), ROOM_TIMEOUT);
  rooms.set(roomId, room);
  console.log(`[relay] room created: ${roomId}`);

  const protocol = baseUrl.startsWith("https") ? "wss" : "ws";
  const host = baseUrl.replace(/^https?:\/\//, "");

  return {
    roomId,
    url: `${protocol}://${host}/sidecar/room/${roomId}`,
    created: room.created.toISOString(),
    hasAgent: false,
    hasExtension: false,
    sessions: [],
  };
}

export function getRoom(roomId: string): Room | undefined {
  return rooms.get(roomId);
}

export function listRooms(): RoomInfo[] {
  return Array.from(rooms.values()).map((r) => ({
    roomId: r.roomId,
    url: "",
    created: r.created.toISOString(),
    hasAgent: r.agentWs !== null,
    hasExtension: r.extensionWs !== null,
    sessions: Array.from(r.sessions.values()),
  }));
}

export function deleteRoom(roomId: string): boolean {
  const room = rooms.get(roomId);
  if (!room) return false;
  destroyRoom(roomId);
  return true;
}

function destroyRoom(roomId: string) {
  const room = rooms.get(roomId);
  if (!room) return;

  if (room.timeout) clearTimeout(room.timeout);
  for (const [, pending] of room.pendingCommands) clearTimeout(pending.timer);

  try { room.agentWs?.close(); } catch {}
  try { room.extensionWs?.close(); } catch {}

  rooms.delete(roomId);
  console.log(`[relay] room destroyed: ${roomId}`);
}

function resetRoomTimeout(room: Room) {
  if (room.timeout) clearTimeout(room.timeout);
  if (!room.agentWs && !room.extensionWs) {
    room.timeout = setTimeout(() => destroyRoom(room.roomId), ROOM_TIMEOUT);
  } else {
    room.timeout = null;
  }
}

// ── WebSocket handlers ───────────────────────────────────────────────

export const wsHandlers = {
  open(ws: ServerWebSocket<WsData>) {
    const { roomId, role } = ws.data;
    const room = rooms.get(roomId);
    if (!room) {
      ws.close(4004, "Room not found");
      return;
    }

    if (role === "agent") {
      if (room.agentWs) {
        try { room.agentWs.close(4001, "Replaced by new agent"); } catch {}
      }
      room.agentWs = ws;
      console.log(`[relay] agent joined room ${roomId}`);
      ws.send(JSON.stringify({ type: "connected", roomId }));
      ws.send(JSON.stringify({ type: "sessions", sessions: Array.from(room.sessions.values()) }));
    } else {
      if (room.extensionWs) {
        try { room.extensionWs.close(4001, "Replaced by new extension"); } catch {}
      }
      room.extensionWs = ws;
      console.log(`[relay] extension joined room ${roomId}`);
      ws.send(JSON.stringify({ type: "connected", roomId }));
      if (room.agentWs) {
        room.agentWs.send(JSON.stringify({ type: "extension_connected" }));
      }
    }

    resetRoomTimeout(room);
  },

  message(ws: ServerWebSocket<WsData>, msg: string | Buffer) {
    const raw = typeof msg === "string" ? msg : msg.toString();
    const { roomId, role } = ws.data;
    const room = rooms.get(roomId);
    if (!room) return;

    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "Invalid JSON" }));
      return;
    }

    if (role === "extension") {
      handleExtensionMessage(room, parsed);
    } else {
      handleAgentMessage(room, ws, parsed);
    }
  },

  close(ws: ServerWebSocket<WsData>) {
    const { roomId, role } = ws.data;
    const room = rooms.get(roomId);
    if (!room) return;

    if (role === "agent" && room.agentWs === ws) {
      room.agentWs = null;
      console.log(`[relay] agent left room ${roomId}`);
      if (room.extensionWs) {
        room.extensionWs.send(JSON.stringify({ type: "agent_disconnected" }));
      }
    } else if (role === "extension" && room.extensionWs === ws) {
      room.extensionWs = null;
      room.sessions.clear();
      console.log(`[relay] extension left room ${roomId}`);
      if (room.agentWs) {
        room.agentWs.send(JSON.stringify({ type: "extension_disconnected" }));
        room.agentWs.send(JSON.stringify({ type: "sessions", sessions: [] }));
      }
      for (const [, pending] of room.pendingCommands) clearTimeout(pending.timer);
      room.pendingCommands.clear();
    }

    resetRoomTimeout(room);
  },
};

// ── Extension message handling ───────────────────────────────────────

function handleExtensionMessage(room: Room, msg: any) {
  if (msg.type === "tab_activated") {
    const event = msg as SessionEvent;
    room.sessions.set(event.sessionId, {
      sessionId: event.sessionId,
      tabId: event.tab.id,
      url: event.tab.url,
      title: event.tab.title,
    });
    console.log(`[relay] room ${room.roomId}: tab activated ${event.tab.url}`);
    forwardToAgent(room, msg);
    forwardToAgent(room, { type: "sessions", sessions: Array.from(room.sessions.values()) });
    return;
  }

  if (msg.type === "tab_deactivated" || msg.type === "tab_closed") {
    const event = msg as SessionEvent;
    room.sessions.delete(event.sessionId);
    forwardToAgent(room, msg);
    forwardToAgent(room, { type: "sessions", sessions: Array.from(room.sessions.values()) });
    return;
  }

  if (msg.type === "tab_updated") {
    const event = msg as SessionEvent;
    const existing = room.sessions.get(event.sessionId);
    if (existing) {
      existing.url = event.tab.url;
      existing.title = event.tab.title;
    }
    forwardToAgent(room, msg);
    return;
  }

  // Command results
  if (msg.id && "success" in msg) {
    const result = msg as CommandResult;
    const pending = room.pendingCommands.get(result.id);
    if (pending) {
      clearTimeout(pending.timer);
      room.pendingCommands.delete(result.id);
    }
    forwardToAgent(room, result);
    return;
  }

  if (msg.type === "pong") return;
}

// ── Agent message handling ───────────────────────────────────────────

function handleAgentMessage(room: Room, ws: ServerWebSocket<WsData>, msg: any) {
  if (msg.type === "ping") {
    ws.send(JSON.stringify({ type: "pong" }));
    return;
  }

  if (msg.action === "tabs" || msg.type === "list_sessions") {
    ws.send(JSON.stringify({ type: "sessions", sessions: Array.from(room.sessions.values()) }));
    return;
  }

  if (msg.id && msg.action) {
    const command = msg as Command;

    if (!room.extensionWs) {
      ws.send(JSON.stringify({
        id: command.id, sessionId: command.sessionId,
        success: false, error: "No extension connected",
      }));
      return;
    }

    if (command.sessionId && !room.sessions.has(command.sessionId)) {
      ws.send(JSON.stringify({
        id: command.id, sessionId: command.sessionId,
        success: false, error: `Session not found: ${command.sessionId}`,
      }));
      return;
    }

    room.extensionWs.send(JSON.stringify(command));

    const timer = setTimeout(() => {
      room.pendingCommands.delete(command.id);
      ws.send(JSON.stringify({
        id: command.id, sessionId: command.sessionId,
        success: false, error: "Command timed out",
      }));
    }, COMMAND_TIMEOUT);

    room.pendingCommands.set(command.id, { timer });
    return;
  }

  ws.send(JSON.stringify({ type: "error", message: "Unknown message format" }));
}

// ── Helpers ──────────────────────────────────────────────────────────

function forwardToAgent(room: Room, msg: object) {
  if (!room.agentWs) return;
  try { room.agentWs.send(JSON.stringify(msg)); } catch {}
}
