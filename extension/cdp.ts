// CDP command implementations via chrome.debugger API

type Target = { tabId: number };

function send(target: Target, method: string, params?: object): Promise<any> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, method, params ?? {}, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

// ── Screenshot ───────────────────────────────────────────────────────

export async function screenshot(
  tabId: number,
  params: { format?: "png" | "jpeg" | "webp"; quality?: number }
): Promise<{ data: string }> {
  const result = await send({ tabId }, "Page.captureScreenshot", {
    format: params.format ?? "png",
    quality: params.quality,
  });
  return { data: result.data }; // base64-encoded image
}

// ── Click ────────────────────────────────────────────────────────────

export async function click(
  tabId: number,
  params: { x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number }
): Promise<void> {
  const { x, y, button = "left", clickCount = 1 } = params;
  const target = { tabId };

  // Move mouse to position
  await send(target, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
  });

  // Press
  await send(target, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button,
    clickCount,
  });

  // Release
  await send(target, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button,
    clickCount,
  });
}

// ── Type text ────────────────────────────────────────────────────────

export async function type(
  tabId: number,
  params: { text: string; delay?: number }
): Promise<void> {
  const { text, delay = 0 } = params;
  const target = { tabId };

  if (delay === 0) {
    // Fast path: insert all text at once
    await send(target, "Input.insertText", { text });
  } else {
    // Character by character with delay
    for (const char of text) {
      await send(target, "Input.insertText", { text: char });
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }
  }
}

// ── Key press ────────────────────────────────────────────────────────

export async function keyPress(
  tabId: number,
  params: { key: string; modifiers?: number }
): Promise<void> {
  const target = { tabId };
  const { key, modifiers = 0 } = params;

  await send(target, "Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    modifiers,
    windowsVirtualKeyCode: keyToCode(key),
  });

  await send(target, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    modifiers,
    windowsVirtualKeyCode: keyToCode(key),
  });
}

function keyToCode(key: string): number {
  const codes: Record<string, number> = {
    Enter: 13,
    Tab: 9,
    Backspace: 8,
    Delete: 46,
    Escape: 27,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
  };
  return codes[key] ?? key.charCodeAt(0);
}

// ── Navigate ─────────────────────────────────────────────────────────

export async function navigate(
  tabId: number,
  params: { url: string }
): Promise<{ frameId: string }> {
  const result = await send({ tabId }, "Page.navigate", { url: params.url });
  return { frameId: result.frameId };
}

// ── Evaluate JS ──────────────────────────────────────────────────────

export async function evaluate(
  tabId: number,
  params: { expression: string; returnByValue?: boolean }
): Promise<{ result: any }> {
  const response = await send({ tabId }, "Runtime.evaluate", {
    expression: params.expression,
    returnByValue: params.returnByValue ?? true,
    awaitPromise: true,
  });

  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.text ??
        response.exceptionDetails.exception?.description ??
        "Evaluation failed"
    );
  }

  return { result: response.result?.value };
}

// ── Get DOM ──────────────────────────────────────────────────────────

export async function getDom(
  tabId: number,
  params: { selector?: string; depth?: number }
): Promise<{ html: string }> {
  const target = { tabId };

  if (params.selector) {
    // Get specific element
    const { result } = await evaluate(tabId, {
      expression: `document.querySelector(${JSON.stringify(params.selector)})?.outerHTML ?? null`,
    });
    return { html: result ?? "" };
  }

  // Get full document
  const doc = await send(target, "DOM.getDocument", {
    depth: params.depth ?? -1,
  });
  const outer = await send(target, "DOM.getOuterHTML", {
    nodeId: doc.root.nodeId,
  });
  return { html: outer.outerHTML };
}

// ── Scroll ───────────────────────────────────────────────────────────

export async function scroll(
  tabId: number,
  params: { x?: number; y?: number; deltaX?: number; deltaY?: number }
): Promise<void> {
  const { x = 0, y = 0, deltaX = 0, deltaY = 0 } = params;
  await send({ tabId }, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x,
    y,
    deltaX,
    deltaY,
  });
}

// ── Wait for selector ────────────────────────────────────────────────

export async function wait(
  tabId: number,
  params: { selector: string; timeout?: number; visible?: boolean }
): Promise<{ found: boolean }> {
  const { selector, timeout = 10_000, visible = false } = params;
  const start = Date.now();
  const interval = 200;

  while (Date.now() - start < timeout) {
    const { result } = await evaluate(tabId, {
      expression: visible
        ? `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            const style = getComputedStyle(el);
            return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
          })()`
        : `!!document.querySelector(${JSON.stringify(selector)})`,
    });

    if (result) return { found: true };
    await new Promise((r) => setTimeout(r, interval));
  }

  return { found: false };
}

// ── Dispatch map ─────────────────────────────────────────────────────

export async function dispatch(
  tabId: number,
  action: string,
  params: Record<string, any>
): Promise<any> {
  switch (action) {
    case "screenshot":
      return screenshot(tabId, params);
    case "click":
      return click(tabId, params);
    case "type":
      return type(tabId, params);
    case "key_press":
      return keyPress(tabId, params);
    case "navigate":
      return navigate(tabId, params);
    case "evaluate":
      return evaluate(tabId, params);
    case "get_dom":
      return getDom(tabId, params);
    case "scroll":
      return scroll(tabId, params);
    case "wait":
      return wait(tabId, params);
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}
