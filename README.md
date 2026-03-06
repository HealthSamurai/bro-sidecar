# Bro Sidecar

Chrome-расширение, которое позволяет AI-агенту подключиться к **реальной пользовательской сессии** в браузере — с cookies, авторизацией, историей. В отличие от Puppeteer/Playwright, которые запускают отдельный пустой браузер, здесь агент работает **в контексте пользователя**.

Extension универсальный — не привязан к конкретному серверу. Агент на любом сервере создаёт комнату, выдаёт WebSocket URL, пользователь вставляет его в расширение и подключается.

## Ключевая идея

```
Playwright/Puppeteer:   Agent → новый Chrome → пустая сессия → нужно логиниться
Наш подход:             Agent (сервер) → URL → Extension → живая вкладка → уже залогинен
```

Extension — как браузер для сайтов: **универсальный клиент** для любых agent-серверов.

## Архитектура

```mermaid
graph LR
    A1["Agent Server A<br/>company-a.com"]
    A2["Agent Server B<br/>my-server.dev"]
    A3["Agent Server C<br/>localhost:9514"]

    Ext["Chrome Extension<br/>(Manifest V3)"]
    Tabs["Browser Tabs<br/>(user session)"]

    A1 <-->|"wss://company-a.com<br/>/sidecar/room/abc-123"| Ext
    A2 <-->|"wss://my-server.dev<br/>/sidecar/room/xyz-789"| Ext
    A3 <-->|"ws://localhost:9514<br/>/sidecar/room/local-001"| Ext

    Ext -->|"chrome.debugger<br/>(CDP 1.3)"| Tabs

    style A1 fill:#1a1a2e,stroke:#4285f4,color:#fff
    style A2 fill:#1a1a2e,stroke:#34a853,color:#fff
    style A3 fill:#1a1a2e,stroke:#fbbc04,color:#fff
    style Ext fill:#1a1a2e,stroke:#e0e0e0,color:#fff
    style Tabs fill:#1a1a2e,stroke:#ea4335,color:#fff
```

**Extension не привязан к серверу.** Агент на любом сервере создаёт комнату, выдаёт WebSocket URL — пользователь вставляет его в extension и подключается.

## Поток подключения

```mermaid
sequenceDiagram
    participant Ag as Agent (сервер)
    participant R as Relay / Server
    participant U as Пользователь
    participant E as Chrome Extension
    participant T as Browser Tab

    Note over Ag,R: 1. Агент создаёт комнату
    Ag->>R: POST /sidecar/rooms → создать комнату
    R-->>Ag: { roomId: "abc-123", url: "wss://server.com/sidecar/room/abc-123" }

    Note over Ag,U: 2. Агент показывает URL пользователю
    Ag->>U: "Подключите браузер: wss://server.com/sidecar/room/abc-123"

    Note over U,E: 3. Пользователь вводит URL в extension popup
    U->>E: Вставляет URL, нажимает Connect
    E->>R: WebSocket connect → wss://server.com/sidecar/room/abc-123

    Note over E,T: 4. Пользователь активирует вкладки
    U->>E: Кликает "Activate" на вкладке
    E->>T: chrome.debugger.attach(tabId, "1.3")
    E->>R: SessionEvent {type: "tab_activated", sessionId, tab}
    R->>Ag: SessionEvent (forward)

    Note over Ag,T: 5. Агент работает с браузером
    Ag->>R: Command {action: "screenshot"}
    R->>E: Command (forward)
    E->>T: Page.captureScreenshot (CDP)
    T-->>E: base64 PNG
    E->>R: CommandResult {success: true, data}
    R->>Ag: CommandResult (forward)
```

## Quick Start

### 1. Relay server

```sh
bun src/index.ts
# [bro-sidecar] relay server listening on http://127.0.0.1:9514
```

### 2. Собрать расширение

```sh
bun run build:extension
# Extension built to dist/extension/
```

### 3. Установить в Chrome

1. Открыть `chrome://extensions`
2. Включить **Developer mode**
3. **Load unpacked** → выбрать `dist/extension/`

### 4. Создать комнату и подключиться

```sh
# Создать комнату
curl -X POST http://localhost:9514/sidecar/rooms
# → {"roomId":"abc-123","url":"ws://localhost:9514/sidecar/room/abc-123"}
```

В extension popup:
1. Вставить URL: `ws://localhost:9514/sidecar/room/abc-123`
2. Нажать **Connect**
3. Нажать **Activate Current Tab** на нужных вкладках

### 5. Подключить агент

```sh
# wscat или любой WebSocket-клиент
wscat -c "ws://localhost:9514/sidecar/room/abc-123?role=agent"

# Список активных вкладок
> {"action":"tabs"}

# Скриншот
> {"id":"1","sessionId":"<uuid>","action":"screenshot","params":{}}

# Клик
> {"id":"2","sessionId":"<uuid>","action":"click","params":{"x":100,"y":200}}
```

## Relay Server

Relay — это WebSocket-сервер с **комнатами**. Может быть встроен в agent-сервер или работать как отдельный сервис.

```mermaid
graph TB
    subgraph "Relay Server"
        HTTP["HTTP API"]
        ROOMS["Rooms"]

        HTTP --> H1["POST /sidecar/rooms<br/>→ создать комнату, получить URL"]
        HTTP --> H2["GET /sidecar/rooms<br/>→ список активных комнат"]
        HTTP --> H3["DELETE /sidecar/rooms/:id<br/>→ закрыть комнату"]

        subgraph ROOMS["Room abc-123"]
            AGT_WS["Agent WebSocket"]
            EXT_WS["Extension WebSocket"]
            STATE["State:<br/>sessions, pending commands"]
        end

        subgraph ROOMS2["Room xyz-789"]
            AGT_WS2["Agent WebSocket"]
            EXT_WS2["Extension WebSocket"]
            STATE2["State"]
        end
    end

    AGT_WS <-->|"Commands ↔ Results"| STATE
    EXT_WS <-->|"Commands ↔ Results"| STATE

    style HTTP fill:#2d2d44,stroke:#34a853,color:#fff
    style ROOMS fill:#1a1a2e,stroke:#4285f4,color:#fff
    style ROOMS2 fill:#1a1a2e,stroke:#fbbc04,color:#fff
```

### HTTP API

```
POST   /sidecar/rooms          # Создать комнату → {roomId, url}
GET    /sidecar/rooms          # Список комнат
DELETE /sidecar/rooms/:id      # Удалить комнату
GET    /                         # Health check
```

### WebSocket URL format

```
wss://{host}/sidecar/room/{roomId}?role={agent|extension}

Примеры:
wss://company-a.com/sidecar/room/abc-123?role=agent
wss://company-a.com/sidecar/room/abc-123?role=extension
ws://localhost:9514/sidecar/room/local-001?role=agent
```

### Room lifecycle

```mermaid
stateDiagram-v2
    [*] --> Created: POST /sidecar/rooms
    Created --> WaitingExtension: Agent connected
    WaitingExtension --> Active: Extension connected
    Active --> Active: Commands flowing
    Active --> WaitingExtension: Extension disconnected
    Active --> Closed: Agent disconnected
    WaitingExtension --> Closed: Timeout (5 min)
    Created --> Closed: Timeout (5 min)
    Closed --> [*]
```

## WebSocket API

Подключение: `ws[s]://{host}/sidecar/room/{roomId}?role=agent|extension`

### Команды (Agent → Extension)

| Action | Params | Результат |
|--------|--------|-----------|
| `tabs` | — | Список активных вкладок |
| `screenshot` | `{format?, quality?}` | `{data: base64}` |
| `click` | `{x, y, button?, clickCount?}` | — |
| `type` | `{text, delay?}` | — |
| `navigate` | `{url}` | `{frameId}` |
| `evaluate` | `{expression, returnByValue?}` | `{result: value}` |
| `get_dom` | `{selector?, depth?}` | `{html: string}` |
| `scroll` | `{deltaX?, deltaY?, x?, y?}` | — |
| `wait` | `{selector, timeout?, visible?}` | `{found: boolean}` |

### Формат сообщений

```jsonc
// Команда
{"id": "1", "sessionId": "uuid", "action": "screenshot", "params": {}}

// Ответ
{"id": "1", "sessionId": "uuid", "success": true, "data": {"data": "base64..."}}

// Ошибка
{"id": "1", "sessionId": "uuid", "success": false, "error": "No active session"}

// Событие
{"type": "tab_activated", "sessionId": "uuid", "tab": {"id": 1, "url": "...", "title": "..."}}
```

### Протокол (типы)

```typescript
// Agent → Server → Extension (команды)
type Command = {
  id: string;            // уникальный ID для корреляции ответов
  sessionId: string;     // целевая tab-сессия
  action: Action;        // тип команды
  params: Record<string, unknown>;
};

type Action =
  | "screenshot" | "click" | "type" | "navigate"
  | "evaluate" | "get_dom" | "scroll" | "wait" | "tabs";

// Extension → Server → Agent (ответы)
type CommandResult = {
  id: string;
  sessionId: string;
  success: boolean;
  data?: unknown;
  error?: string;
};

// Session Events (Extension → Server → Agent)
type SessionEvent = {
  type: "tab_activated" | "tab_deactivated" | "tab_updated" | "tab_closed";
  sessionId: string;
  tab: { id: number; url: string; title: string };
};
```

### События (Extension → Agent)

| Event | Когда |
|-------|-------|
| `tab_activated` | Пользователь активировал вкладку |
| `tab_deactivated` | Пользователь деактивировал вкладку |
| `tab_updated` | URL или title вкладки изменился |
| `tab_closed` | Вкладка закрыта |
| `extension_connected` | Extension подключился к комнате |
| `extension_disconnected` | Extension отключился |

## Chrome Extension

### Chrome APIs

```mermaid
graph TD
    EXT["Chrome Extension<br/>(Manifest V3)"]

    EXT --> DBG["chrome.debugger<br/>CDP attach/detach/sendCommand<br/>Полный контроль вкладки"]
    EXT --> TAB["chrome.tabs<br/>Query, create, update, remove<br/>Управление вкладками"]
    EXT --> SCR["chrome.scripting<br/>executeScript, insertCSS<br/>Лёгкая инъекция"]
    EXT --> STR["chrome.storage<br/>local.get/set<br/>Persist URL + sessions"]
    EXT --> NM["Native Messaging<br/>connectNative<br/>Альтернатива WS"]

    DBG --> CDP_DOMAINS

    subgraph CDP_DOMAINS["CDP Domains (через debugger)"]
        PAGE["Page<br/>navigate, captureScreenshot"]
        INPUT["Input<br/>dispatchMouseEvent<br/>dispatchKeyEvent<br/>insertText"]
        DOM["DOM<br/>getDocument<br/>getOuterHTML"]
        RT["Runtime<br/>evaluate"]
        NET["Network<br/>enable, intercept"]
        FETCH["Fetch<br/>request interception"]
    end

    style EXT fill:#1a1a2e,stroke:#fbbc04,color:#fff
    style DBG fill:#2d2d44,stroke:#4285f4,color:#fff
    style CDP_DOMAINS fill:#111,stroke:#666,color:#fff
```

**Ограничения:**
- Открытие DevTools на вкладке **отключает** `chrome.debugger` connection
- MV3 service worker засыпает без активности — нужен keepalive ping (20s)
- WebSocket в service workers поддерживается с Chrome 116+

### CDP-команды: детали реализации

```mermaid
graph LR
    subgraph screenshot
        SS_IN["params: {format?, quality?}"] --> SS_CDP["Page.captureScreenshot"]
        SS_CDP --> SS_OUT["{ data: base64 }"]
    end

    subgraph click
        CL_IN["params: {x, y, button?}"] --> CL1["mouseMoved(x,y)"]
        CL1 --> CL2["mousePressed(x,y)"]
        CL2 --> CL3["mouseReleased(x,y)"]
    end

    subgraph type
        TY_IN["params: {text, delay?}"] --> TY_FAST["Input.insertText(text)"]
        TY_IN --> TY_SLOW["for char: insertText(char) + delay"]
    end

    subgraph navigate
        NV_IN["params: {url}"] --> NV_CDP["Page.navigate(url)"]
        NV_CDP --> NV_OUT["{ frameId }"]
    end

    subgraph evaluate
        EV_IN["params: {expression}"] --> EV_CDP["Runtime.evaluate<br/>returnByValue, awaitPromise"]
        EV_CDP --> EV_OUT["{ result: value }"]
    end

    subgraph get_dom
        GD_IN["params: {selector?}"] --> GD_SEL["Runtime.evaluate<br/>querySelector.outerHTML"]
        GD_IN --> GD_FULL["DOM.getDocument +<br/>DOM.getOuterHTML"]
    end

    subgraph scroll
        SC_IN["params: {deltaX?, deltaY?}"] --> SC_CDP["mouseWheel(x,y,dX,dY)"]
    end

    subgraph wait
        WT_IN["params: {selector, timeout?}"] --> WT_POLL["poll querySelector<br/>every 200ms"]
        WT_POLL --> WT_OUT["{ found: bool }"]
    end
```

### Extension state machine

```mermaid
stateDiagram-v2
    [*] --> Disconnected: Extension installed

    Disconnected --> Connecting: User enters URL + Connect
    Connecting --> Connected: WebSocket open
    Connecting --> Disconnected: Connection failed

    Connected --> Disconnected: User clicks Disconnect
    Connected --> Disconnected: WebSocket closed
    Connected --> Connected: Activate/deactivate tabs

    state Connected {
        [*] --> Idle
        Idle --> TabActive: User activates tab
        TabActive --> Idle: User deactivates tab
        TabActive --> Executing: Command received
        Executing --> TabActive: Result sent
    }
```

### Service worker lifecycle

```mermaid
graph TB
    subgraph "Service Worker (background.ts)"
        INIT["Init: restoreState()"]

        subgraph "Connection"
            URL["User-provided URL<br/>(from chrome.storage)"]
            CONN["WebSocket connect"]
            RECONN["auto-reconnect (3s)"]
            PING["keepalive ping (20s)"]
        end

        subgraph "Tab Management"
            ACT["activateTab(tabId)"]
            DEACT["deactivateTab(tabId)"]
            STORE["chrome.storage.local<br/>(URL + sessions)"]
        end

        subgraph "Command Dispatch"
            RECV["receive Command"]
            CDP["cdp.dispatch(tabId, action, params)"]
            RESP["send CommandResult"]
        end
    end

    INIT --> URL
    URL -->|"has URL"| CONN
    CONN -->|"on close"| RECONN
    RECONN -->|"3s"| CONN
    CONN --> PING

    ACT -->|"debugger.attach"| CDP_EN["Enable: Page, DOM,<br/>Runtime, Network"]
    ACT --> STORE
    DEACT -->|"debugger.detach"| STORE

    RECV --> CDP --> RESP

    style INIT fill:#2d2d44,stroke:#4285f4,color:#fff
    style URL fill:#2d2d44,stroke:#fbbc04,color:#fff
```

## Agent Skill (CLI)

Для использования агентом (Claude Code и др.) есть skill в `skills/bro-sidecar/`:

```bash
# Создать комнату и получить URL для пользователя
sidecar create
# → Room created: abc-123
# → URL: ws://localhost:9514/sidecar/room/abc-123
# → Tell the user to paste this URL in the Agent WebDriver Chrome extension

# Посмотреть список комнат
sidecar rooms

# Дождаться подключения пользователя, посмотреть вкладки
sidecar tabs ws://localhost:9514/sidecar/room/abc-123

# Скриншот (сохраняет PNG в /tmp/)
sidecar screenshot ws://localhost:9514/sidecar/room/abc-123 <session-id>

# Клик, ввод текста, навигация
sidecar click ws://localhost:9514/sidecar/room/abc-123 <session-id> 500 300
sidecar type ws://localhost:9514/sidecar/room/abc-123 <session-id> "search query"
sidecar navigate ws://localhost:9514/sidecar/room/abc-123 <session-id> https://example.com

# Выполнить JS, получить DOM
sidecar evaluate ws://localhost:9514/sidecar/room/abc-123 <session-id> "document.title"
sidecar dom ws://localhost:9514/sidecar/room/abc-123 <session-id> "main"

# Прокрутка, ожидание элемента
sidecar scroll ws://localhost:9514/sidecar/room/abc-123 <session-id> 300
sidecar wait ws://localhost:9514/sidecar/room/abc-123 <session-id> ".loaded" 5000
```

Переменная `SIDECAR_RELAY` задаёт relay по умолчанию (default: `http://localhost:9514`).

### Как библиотека

```typescript
import { createRoom, connectAgent, sendCommand, waitForExtension } from "./sidecar.ts";

// Создать комнату
const room = await createRoom("http://localhost:9514");
console.log("Tell user to connect:", room.url);

// Подключиться как агент
const ws = await connectAgent(room.url);

// Дождаться подключения пользователя
await waitForExtension(ws);

// Работать с браузером
const result = await sendCommand(ws, { action: "tabs" });
const sessionId = result.data.tabs[0].sessionId;

await sendCommand(ws, { action: "screenshot", sessionId });
await sendCommand(ws, { action: "click", sessionId, params: { x: 100, y: 200 } });
await sendCommand(ws, { action: "type", sessionId, params: { text: "hello" } });
await sendCommand(ws, { action: "evaluate", sessionId, params: { expression: "document.title" } });
```

### Типичный workflow агента

1. `sidecar create` — создать комнату
2. Показать пользователю URL: *"Вставьте в расширение Bro Sidecar: `ws://...`"*
3. `sidecar tabs <url>` — дождаться подключения, получить session-id
4. `sidecar screenshot <url> <sid>` — посмотреть что на экране
5. `sidecar click/type/navigate` — взаимодействовать
6. Повторять 4-5 пока задача не выполнена

## Интеграция в свой сервер

Любой сервер может стать relay, реализовав WebSocket endpoint с room-based маршрутизацией:

```typescript
// Минимальный relay endpoint
server.get("/sidecar/rooms", () => { /* список комнат */ });
server.post("/sidecar/rooms", () => { /* создать комнату, вернуть URL */ });
server.ws("/sidecar/room/:roomId", {
  // Мост: agent WS ↔ extension WS
  // Протокол: Command / CommandResult / SessionEvent (JSON)
});
```

Или использовать наш relay как библиотеку:

```typescript
import { createRoom, wsHandlers } from "./src/relay.ts";
```

## Существующие проекты

```mermaid
graph TB
    subgraph "Extension-based (подключение к живой сессии)"
        PW["Playwriter<br/>Extension + CLI + MCP<br/>WS relay :19988"]
        OC["OpenClaw<br/>Extension + Managed + Remote<br/>WS relay :18792"]
        AC["Claude for Chrome<br/>Extension + Anthropic SDK<br/>debugger.attach + CDP"]
        NB["Nanobrowser<br/>Extension + multi-agent<br/>AI внутри расширения"]
        BB["BrowserBee<br/>Extension + Playwright<br/>privacy-first"]
    end

    subgraph "CDP-based (отдельный браузер)"
        BU["Browser-Use<br/>Playwright + connect_over_cdp<br/>--remote-debugging-port"]
        DM["DevTools MCP<br/>Puppeteer + MCP server<br/>Google Official"]
    end

    style PW fill:#2d2d44,stroke:#4285f4,color:#fff
    style OC fill:#2d2d44,stroke:#4285f4,color:#fff
    style AC fill:#2d2d44,stroke:#4285f4,color:#fff
    style NB fill:#2d2d44,stroke:#4285f4,color:#fff
    style BB fill:#2d2d44,stroke:#4285f4,color:#fff
    style BU fill:#2d2d44,stroke:#ea4335,color:#fff
    style DM fill:#2d2d44,stroke:#ea4335,color:#fff
```

| Проект | Подход | User session | Наше отличие |
|--------|--------|:---:|------|
| **Playwriter** | Extension + WS relay + MCP | Yes | Привязан к localhost relay |
| **OpenClaw** | Extension + WS relay | Yes | Фиксированный сервер |
| **Claude for Chrome** | Extension + Anthropic SDK | Yes | Привязан к Anthropic API |
| **Nanobrowser** | Extension + LLM | Yes | AI внутри расширения |
| **BrowserBee** | Extension + Playwright | Yes | Playwright внутри |
| **Browser-Use** | Playwright + CDP | No | Отдельный браузер |
| **DevTools MCP** | Puppeteer + MCP | No | Отдельный браузер |
| **Мы** | Extension + **любой** сервер по URL | Yes | **Универсальный клиент** |

**Наше ключевое отличие:** extension не привязан к конкретному серверу. Любой сервер может реализовать WebSocket endpoint по нашему протоколу — extension подключится по URL.

## Безопасность

```mermaid
graph TD
    subgraph "Защитные меры"
        C["Click-to-activate<br/>Пользователь явно выбирает вкладки"]
        V["Visible indicator<br/>Chrome баннер 'being debugged'"]
        O["User override<br/>DevTools отключает debugger"]
        B["Badge ON<br/>На контролируемых вкладках"]
        U["User-initiated<br/>Пользователь вводит URL вручную"]
        D["Disconnect<br/>Кнопка отключения в popup"]
    end

    subgraph "Риски"
        R1["Man-in-the-middle<br/>если WS без TLS"]
        R2["debugger permission =<br/>полный CDP-доступ"]
        R3["Фишинг URL<br/>подмена сервера"]
    end

    R1 -.->|"Решение"| TLS["Использовать wss://"]
    R2 -.->|"by design"| C
    R3 -.->|"Решение"| TRUST["Показывать домен сервера<br/>в popup перед подключением"]

    style C fill:#1b5e20,stroke:#4caf50,color:#fff
    style V fill:#1b5e20,stroke:#4caf50,color:#fff
    style O fill:#1b5e20,stroke:#4caf50,color:#fff
    style B fill:#1b5e20,stroke:#4caf50,color:#fff
    style U fill:#1b5e20,stroke:#4caf50,color:#fff
    style D fill:#1b5e20,stroke:#4caf50,color:#fff
    style R1 fill:#b71c1c,stroke:#f44336,color:#fff
    style R2 fill:#b71c1c,stroke:#f44336,color:#fff
    style R3 fill:#b71c1c,stroke:#f44336,color:#fff
    style TLS fill:#e65100,stroke:#ff9800,color:#fff
    style TRUST fill:#e65100,stroke:#ff9800,color:#fff
```

## Структура проекта

```
src/
├── index.ts              # Relay server: Bun.serve() + room-based WS routing
├── protocol.ts           # Типы: Command, CommandResult, SessionEvent, RoomInfo
└── relay.ts              # Room registry, WS routing, pending commands

extension/
├── manifest.json         # Manifest V3: debugger, tabs, activeTab, storage
├── background.ts         # Service worker: dynamic URL connection + CDP bridge
├── cdp.ts                # CDP commands: screenshot, click, type, navigate, evaluate, ...
├── popup.html            # UI: URL input, connect/disconnect, activate tabs
├── popup.ts              # Popup logic
└── icons/                # Extension icons

scripts/
├── build-extension.ts    # Bun.build() → dist/extension/
└── gen-icons.ts          # Icon generator

../../../skills/bro-sidecar/ # Agent skill (symlinked into .claude/skills/)
├── SKILL.md                # Skill manifest (name, description, allowed-tools)
└── sidecar.ts              # CLI + library: create, tabs, screenshot, click, ...

vendor/                   # Reference implementations (git submodules)
├── playwriter/           # Extension + WS relay + MCP
├── browser-use/          # Playwright + CDP (Python)
├── chrome-devtools-mcp/  # Puppeteer + MCP (Google)
├── nanobrowser/          # Extension + multi-agent
├── browserbee/           # Extension + Playwright
├── anthropic-quickstarts/# Anthropic computer-use reference
└── claude-for-chrome/    # Claude Chrome Extension internals (gist)
```

## Скрипты

```sh
bun src/index.ts              # Запустить relay server
bun --watch src/index.ts      # Dev mode с live reload
bun run build:extension       # Собрать расширение в dist/extension/
bun scripts/gen-icons.ts      # Перегенерировать иконки
```

## TODO

- [ ] Встроить relay в agentic-dojo (pages/sidecar.tsx)
- [ ] MCP-сервер для интеграции с Claude/Cursor
- [ ] Accessibility tree вместо/вместе с DOM
- [ ] Запись/воспроизведение сценариев
- [ ] History подключений в extension
- [ ] Trusted servers list в extension settings
