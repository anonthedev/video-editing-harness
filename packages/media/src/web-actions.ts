import type { Page } from "playwright";
import type { WebCaptureAction } from "@shilp/core";

const DEFAULT_KEY_DELAY_MS = 85;
const DEFAULT_RESULT_HOLD_MS = 1000;

export function validateActionTiming(actions: WebCaptureAction[], budgetMs: number): void {
  let earliestEnd = 0;
  let lastCue = 0;
  for (const [i, action] of actions.entries()) {
    if (action.atMs !== undefined && action.atMs < lastCue) {
      throw new Error(`Web action ${i + 1}: atMs must be in chronological order.`);
    }
    lastCue = action.atMs ?? lastCue;
    earliestEnd = Math.max(earliestEnd, lastCue);
    if (action.type === "type") {
      earliestEnd += Array.from(action.text).length * (action.delayMs ?? DEFAULT_KEY_DELAY_MS);
    } else if (action.type === "waitFor") {
      earliestEnd += action.holdMs ?? DEFAULT_RESULT_HOLD_MS;
    } else if (action.type === "scroll") {
      earliestEnd += action.durationMs;
    }
    if (earliestEnd > budgetMs || lastCue >= budgetMs) {
      throw new Error(`Web action ${i + 1} cannot fit in ${budgetMs} ms. Increase durationSec or shorten the sequence.`);
    }
  }
}

// Return selectors usable on a fresh visit without exposing current input values.
export async function inspectWebControls(page: Page) {
  return page.evaluate(() => {
    function selectorFor(el: Element): string {
      for (const attr of ["id", "data-testid", "name", "placeholder", "aria-label"]) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        const selector = el.localName + "[" + attr + '="' + CSS.escape(value) + '"]';
        if (document.querySelectorAll(selector).length === 1) return selector;
      }
      const parts: string[] = [];
      for (let node: Element | null = el; node; node = node.parentElement) {
        const siblings = node.parentElement?.children;
        const index = siblings ? Array.from(siblings).indexOf(node) + 1 : 1;
        parts.unshift(node.localName + ":nth-child(" + index + ")");
        if (document.querySelectorAll(parts.join(" > ")).length === 1) break;
      }
      return parts.join(" > ");
    }

    const controls = document.querySelectorAll<HTMLElement>(
      'input,textarea,select,button,a[href],[role="button"],[role="tab"],[contenteditable="true"]',
    );
    return Array.from(controls)
      .filter((el) => el.checkVisibility() && !el.matches('input[type="password"],input[type="file"],input[type="hidden"]'))
      .slice(0, 60)
      .map((el) => ({
        selector: selectorFor(el),
        kind: el.getAttribute("role") || el.getAttribute("type") || el.localName,
        label: (el.getAttribute("aria-label") || el.getAttribute("placeholder") ||
          (el instanceof HTMLInputElement && el.labels?.[0]?.innerText) ||
          (el.isContentEditable ? "" : el.innerText) || "").trim().slice(0, 120),
      }));
  });
}

export async function scrollWebPage(page: Page, durationMs: number, scrollPx: number) {
  await page.evaluate(async ({ ms, dy }) => {
    const startY = window.scrollY;
    const startTs = performance.now();
    await new Promise<void>((resolve) => {
      function step(now: number) {
        const u = Math.min(1, Math.max(0, (now - startTs) / Math.max(1, ms)));
        if (dy !== 0) window.scrollTo(0, startY + dy * u * u * (3 - 2 * u));
        if (u < 1) requestAnimationFrame(step);
        else resolve();
      }
      requestAnimationFrame(step);
    });
  }, { ms: durationMs, dy: scrollPx });
}

async function waitForResult(
  page: Page,
  action: Extract<WebCaptureAction, { type: "waitFor" }>,
  budgetMs: number,
) {
  const holdMs = action.holdMs ?? DEFAULT_RESULT_HOLD_MS;
  const timeout = budgetMs - holdMs;
  if (timeout <= 0) throw new Error("No time left for the result and its hold.");
  const result = action.selector
    ? page.locator("css=" + action.selector, { hasText: action.text })
    : page.getByText(action.text!, { exact: true });
  const deadline = performance.now() + timeout;
  await result.waitFor({ state: "visible", timeout });
  await result.scrollIntoViewIfNeeded({ timeout: Math.max(1, deadline - performance.now()) });
  const readyAt = performance.now();
  if (holdMs) await page.waitForTimeout(holdMs);
  const box = await result.boundingBox({ timeout: 250 });
  const view = page.viewportSize()!;
  if (!box || box.x >= view.width || box.y >= view.height ||
      box.x + box.width <= 0 || box.y + box.height <= 0) {
    throw new Error("Result disappeared or moved outside the viewport.");
  }
  return readyAt;
}

async function performAction(page: Page, action: WebCaptureAction, timeout: number) {
  if (action.type === "waitFor") {
    return waitForResult(page, action, timeout);
  }
  if (action.type === "clickAt") {
    const view = page.viewportSize()!;
    if (action.x >= view.width || action.y >= view.height) {
      throw new Error("Click coordinates outside the CSS viewport.");
    }
    return page.mouse.click(action.x, action.y);
  }
  if (action.type === "scroll") {
    return scrollWebPage(page, Math.min(action.durationMs, timeout), action.scrollPx);
  }
  const target = page.locator("css=" + action.selector);
  switch (action.type) {
    case "type": {
      const current = await target.evaluate((el) => {
        if (el.matches(":disabled, [readonly], [aria-readonly=true]")) return "unsupported";
        if (el instanceof HTMLTextAreaElement ||
            (el instanceof HTMLInputElement && ["text", "search", "url", "email", "tel", "number"].includes(el.type))) {
          return el.value ? "populated" : "empty";
        }
        if (el instanceof HTMLElement && el.isContentEditable) {
          return el.innerText ? "populated" : "empty";
        }
        return "unsupported";
      }, undefined, { timeout });
      if (current === "unsupported") throw new Error("Choose an editable text field for public demo text.");
      if (current === "populated") await target.fill("", { timeout });
      await target.pressSequentially(action.text, {
        delay: action.delayMs ?? DEFAULT_KEY_DELAY_MS,
        timeout,
      });
      const entered = await target.evaluate((el) =>
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.value
          : el.textContent,
        undefined, { timeout },
      );
      if (entered !== action.text) {
        throw new Error("The field did not retain the requested text.");
      }
      return;
    }
    case "click":
      return target.click({ timeout });
    case "hover":
      return target.hover({ timeout });
    case "press":
      return target.press(action.key, { timeout });
    case "select":
      await target.selectOption({ label: action.label }, { timeout });
  }
}

export async function runWebActions(page: Page, actions: WebCaptureAction[], budgetMs: number) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const timings = [];
  for (const [i, action] of actions.entries()) {
    const wait = (action.atMs ?? 0) - elapsed();
    if (wait > 0) await page.waitForTimeout(wait);
    const startMs = elapsed();
    try {
      if (startMs >= budgetMs) throw new Error("Recording time exhausted.");
      const readyAt = await performAction(page, action, budgetMs - startMs);
      const endMs = elapsed();
      // requestAnimationFrame can finish one frame beyond the requested scroll.
      const graceMs = action.type === "scroll" ? 34 : 0;
      if (endMs > budgetMs + graceMs) throw new Error("Action ran past the end of the clip.");
      timings.push({
        type: action.type,
        startMs,
        ...(readyAt !== undefined ? { readyMs: Math.round(readyAt - start) } : {}),
        endMs,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new Error(`Web action ${i + 1} (${action.type}) failed: ${reason} Check the selector with image mode or increase durationSec.`);
    }
  }
  return timings;
}
