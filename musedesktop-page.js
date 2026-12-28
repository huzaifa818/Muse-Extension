(() => {
  if (window !== window.top || !/^https:\/\/(muse\.ai|production\.museai\.com)$/.test(location.origin)) return;

  function connectHeartbeat() {
    if (window.__musedesktopPagePort) return;
    let port;
    try {
      port = chrome.runtime.connect({ name: "musedesktop-page" });
    } catch {
      return;
    }
    window.__musedesktopPagePort = port;
    const heartbeat = setInterval(() => {
      try { port.postMessage({ type: "heartbeat" }); }
      catch { clearInterval(heartbeat); }
    }, 20000);
    port.onDisconnect.addListener(() => {
      clearInterval(heartbeat);
      if (window.__musedesktopPagePort === port)
        window.__musedesktopPagePort = null;
    });
    addEventListener("pagehide", () => {
      clearInterval(heartbeat);
      try { port.disconnect(); } catch {}
      if (window.__musedesktopPagePort === port)
        window.__musedesktopPagePort = null;
    }, { once: true });
  }

  if (window.__musedesktopPageBridge) {
    connectHeartbeat();
    return;
  }
  window.__musedesktopPageBridge = true;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const visible = (el) => {
    if (!(el instanceof HTMLElement)) return false;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" &&
      Number(style.opacity) !== 0 && r.width > 0 && r.height > 0;
  };
  const hint = (el) => [
    el.getAttribute("aria-label"), el.getAttribute("placeholder"),
    el.getAttribute("data-placeholder"), el.getAttribute("name"),
    el.id, el.getAttribute("data-testid"), el.getAttribute("title")
  ].filter(Boolean).join(" ").toLowerCase();

  function composer() {
    const nodes = [...document.querySelectorAll(
      'textarea, [contenteditable="true"], [role="textbox"], input[type="text"]'
    )].filter((el) => {
      if (!visible(el) || el.disabled || el.readOnly) return false;
      if (el.closest('[role="dialog"]') && !el.closest("form")) return false;
      return !/search|email|password|code/.test(hint(el));
    });
    const ranked = nodes.map((el) => {
      const label = hint(el);
      let score = 0;
      if (/message|ask|chat|prompt|reply/.test(label)) score += 20;
      if (el.matches("textarea")) score += 5;
      if (el.isContentEditable) score += 4;
      if (el.closest("form")) score += 3;
      if (el.getAttribute("role") === "textbox") score += 1;
      return { el, score };
    }).sort((a, b) => b.score - a.score);
    if (!ranked.length) {
      if (/sign in|log in|continue with/i.test(document.body?.innerText || ""))
        throw new Error("Muse is signed out in this Chrome profile. Sign in to Muse, then try again.");
      throw new Error("Muse chat input was not found. Open a new Muse chat and retry.");
    }
    if (ranked.length > 1 && ranked[0].score === ranked[1].score)
      throw new Error("Muse has more than one possible chat input. Open a new Muse chat and retry.");
    if (ranked[0].score < 5)
      throw new Error("Muse chat input could not be identified safely.");
    return ranked[0].el;
  }

  function textOf(el) {
    return ("value" in el ? el.value : el.innerText || el.textContent || "").trim();
  }

  function assistantMessages() {
    const selectors = [
      '[data-message-author-role="assistant"]',
      '[data-role="assistant"]',
      '[data-author="assistant"]',
      '[data-testid*="assistant-message"]',
      '[data-testid*="assistantMessage"]',
      '[data-testid*="message-assistant"]',
      '[data-testid*="response-message"]',
      '[class*="assistant-message"]',
      '[class*="assistantMessage"]'
    ];
    const found = new Set();
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) if (visible(el)) found.add(el);
    }
    return [...found].map((el) => ({ el, text: textOf(el) })).filter((x) => x.text);
  }

  async function attachScreenshot(value) {
    if (typeof value !== "string" || !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(value))
      throw new Error("The desktop screenshot format is not supported.");
    const encoded = value.slice(value.indexOf(",") + 1);
    const binary = atob(encoded);
    if (binary.length > 12 * 1024 * 1024)
      throw new Error("The screenshot is too large to send to Muse.");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const mime = value.slice(5, value.indexOf(";"));
    const file = new File([bytes], "musedesktop-screen." + (mime === "image/png" ? "png" : "jpg"), { type: mime });
    const inputs = [...document.querySelectorAll('input[type="file"]')].filter((el) =>
      /image/.test((el.accept || "").toLowerCase())
    );
    if (inputs.length !== 1)
      throw new Error("Muse's image upload control could not be identified safely.");
    const transfer = new DataTransfer();
    transfer.items.add(file);
    inputs[0].files = transfer.files;
    inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
    inputs[0].dispatchEvent(new Event("change", { bubbles: true }));
    await wait(700);
  }

  function setText(el, value) {
    el.focus();
    if (el.isContentEditable) {
      const selection = getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand("insertText", false, value)) {
        el.textContent = value;
      }
      el.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertText", data: value
      }));
      return;
    }
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true, inputType: "insertText", data: value
    }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function sendButton(el) {
    const form = el.closest("form");
    const scope = form || document;
    const buttons = [...scope.querySelectorAll("button,[role=button]")].filter(visible);
    const ranked = buttons.map((button) => {
      const label = hint(button) + " " + (button.innerText || "").toLowerCase();
      let score = /send|submit|message/.test(label) ? 20 : 0;
      if (button.type === "submit") score += 10;
      if (/voice|microphone|audio|attach|upload|file/.test(label)) score = -100;
      return { button, score };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    if (ranked.length && (ranked.length === 1 || ranked[0].score > ranked[1].score))
      return ranked[0].button;
    const submit = form?.querySelector('button[type="submit"]');
    if (submit && visible(submit)) return submit;
    return null;
  }

  function busy() {
    return Boolean(document.querySelector(
      '[aria-busy="true"],[data-loading="true"],[data-testid*="stop-generating"],button[aria-label*="Stop"]'
    ));
  }

  async function run(request) {
    if (!request || !Number.isSafeInteger(request.id) || request.id < 1)
      throw new Error("Invalid desktop request.");
    const prompt = String(request.text || "").trim();
    if (!prompt || prompt.length > 30000) throw new Error("The desktop request is empty or too long.");

    const input = composer();
    if (request.image) await attachScreenshot(request.image);
    const before = assistantMessages();
    const beforeNodes = new Set(before.map((x) => x.el));
    const beforeText = new Map(before.map((x) => [x.el, x.text]));
    setText(input, prompt);

    const button = sendButton(input);
    if (button) {
      if (button.disabled) throw new Error("Muse send button is disabled. Wait for the current response to finish.");
      button.click();
    } else {
      // Only send Enter when the composer itself is uniquely identified.
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter", code: "Enter", bubbles: true, cancelable: true
      }));
      input.dispatchEvent(new KeyboardEvent("keyup", {
        key: "Enter", code: "Enter", bubbles: true
      }));
    }

    const submitted = Date.now();
    let candidate = "";
    let stableSince = 0;
    let sawBusy = false;
    while (Date.now() - submitted < 150000) {
      await wait(500);
      if (busy()) {
        sawBusy = true;
        candidate = "";
        stableSince = 0;
        continue;
      }
      const current = assistantMessages();
      const latest = current.filter((x) =>
        !beforeNodes.has(x.el) || x.text !== beforeText.get(x.el)
      ).at(-1)?.text || "";
      if (latest && latest !== prompt) {
        if (latest !== candidate) {
          candidate = latest;
          stableSince = Date.now();
        } else if (Date.now() - stableSince >= 1800 && (sawBusy || Date.now() - submitted >= 3000)) {
          return latest;
        }
      }
    }
    throw new Error(
      candidate
        ? "Muse's reply did not finish. Check the Muse tab and try again."
        : "No new Muse text reply was detected. The page layout may have changed; no action was repeated."
    );
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !["musedesktop.run", "musedesktop.check"].includes(message.type)) return false;
    if (message.type === "musedesktop.check") {
      try { composer(); sendResponse({ ok: true }); }
      catch (error) { sendResponse({ ok: false, error: error.message }); }
      return false;
    }
    run(message.request).then(
      (text) => sendResponse({ ok: true, text }),
      (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
    );
    return true;
  });

  // Keep the MV3 worker available while this dedicated Muse tab is open.
  // The alarm remains the recovery path if Chrome suspends the worker.
  connectHeartbeat();
})();