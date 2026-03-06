import { wsHandlers, createRoom, listRooms, deleteRoom, getRoom, type WsData } from "./relay.ts";

const PORT = Number(process.env.SIDECAR_PORT || 9514);
const HOST = process.env.SIDECAR_HOST || "127.0.0.1";

Bun.serve({
  hostname: HOST,
  port: PORT,
  routes: {
    "/": () =>
      Response.json({
        name: "bro-sidecar",
        rooms: listRooms().length,
      }),
  },
  async fetch(req, server) {
    const url = new URL(req.url);

    // ── Room HTTP API ──────────────────────────────────────────────

    if (url.pathname === "/sidecar/rooms" && req.method === "POST") {
      const baseUrl = `${url.protocol}//${url.host}`;
      const room = createRoom(baseUrl);
      return Response.json(room, { status: 201 });
    }

    if (url.pathname === "/sidecar/rooms" && req.method === "GET") {
      return Response.json(listRooms());
    }

    const deleteMatch = url.pathname.match(/^\/sidecar\/rooms\/([^/]+)$/);
    if (deleteMatch && req.method === "DELETE") {
      const ok = deleteRoom(deleteMatch[1]);
      if (!ok) return Response.json({ error: "Room not found" }, { status: 404 });
      return Response.json({ ok: true });
    }

    // ── WebSocket upgrade ──────────────────────────────────────────

    const wsMatch = url.pathname.match(/^\/sidecar\/room\/([^/]+)$/);
    if (wsMatch) {
      const roomId = wsMatch[1];
      if (!getRoom(roomId)) {
        return Response.json({ error: "Room not found" }, { status: 404 });
      }
      const role = (url.searchParams.get("role") ?? "extension") as WsData["role"];
      if (server.upgrade(req, { data: { roomId, role } })) return;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    return new Response("Not found", { status: 404 });
  },
  websocket: {
    open(ws: any) { wsHandlers.open(ws); },
    message(ws: any, msg: any) { wsHandlers.message(ws, msg); },
    close(ws: any) { wsHandlers.close(ws); },
  },
});

console.log(`[bro-sidecar] relay server listening on http://${HOST}:${PORT}`);
