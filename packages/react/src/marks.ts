// What editing draws on the page. It stands in a shadow tree and in the layer above everything, with each
// style set on the element itself: no stylesheet of the page reaches it, it reaches nothing of the page,
// and a policy that forbids style elements does not stop it.

const PILL =
  "position:absolute;box-sizing:border-box;border-radius:20px;padding:9px 16px;background:#0056e9;color:#fff;" +
  "font:600 15px/22px system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;box-shadow:0 8px 24px rgba(5,7,15,.24)";

export type Mark = { boxes: DOMRect[]; label?: string };

export function createMarks() {
  const host = document.createElement("locodeck-marks");
  host.style.cssText = "all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483647!important";
  const layer = document.createElement("div");
  layer.popover = "manual";
  layer.style.cssText =
    "position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;overflow:hidden;background:none;color:#fff;pointer-events:none;forced-color-adjust:none;direction:ltr;text-align:left;outline:0";
  layer.tabIndex = -1;
  const drawn = document.createElement("div");
  // what a screen reader says
  const voice = document.createElement("div");
  voice.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)";
  voice.setAttribute("aria-live", "assertive");
  const bar = document.createElement("div");
  layer.append(drawn, voice, bar);
  host.attachShadow({ mode: "open" }).append(layer);

  const open = () => {
    if (!host.isConnected) document.documentElement.append(host);
    if (layer.showPopover && !layer.matches(":popover-open")) layer.showPopover();
  };

  return {
    host,
    layer,
    draw(marks: Mark[]) {
      if (marks.length) open();
      // Lines of a text and texts beside each other overlap a little. Together they are one tint, without
      // seams, that shows on light, dark and blue.
      const shape = document.createElement("div");
      shape.style.opacity = ".42";
      drawn.replaceChildren(shape);
      for (const { boxes, label } of marks) {
        for (const { left, top, width, height } of boxes) {
          const line = document.createElement("div");
          const round = Math.min(14, height / 2 + 3);
          line.style.cssText = `position:absolute;left:${left - 5}px;top:${top - 3}px;width:${width + 10}px;height:${height + 6}px;border-radius:${round}px;background:#8ea6ff`;
          shape.append(line);
        }
        if (label === undefined || !boxes.length) continue;
        const pill = document.createElement("div");
        pill.textContent = label;
        const top = Math.min(...boxes.map((box) => box.top));
        const bottom = Math.max(...boxes.map((box) => box.bottom));
        const place = bottom + 56 < innerHeight ? bottom + 10 : Math.max(8, top - 50);
        pill.style.cssText = `${PILL};max-width:min(420px,calc(100% - 16px));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;top:${place}px`;
        drawn.append(pill);
        // beside the start of the text, and never past the edge of the screen
        pill.style.left = `${Math.max(8, Math.min(boxes[0].left - 5, innerWidth - pill.offsetWidth - 8))}px`;
      }
    },
    say(text: string) {
      voice.textContent = text;
    },
    // A line at the bottom, with a button that ends it for those who have no Escape key
    show(text: string, end?: () => void) {
      open();
      const line = document.createElement("div");
      line.textContent = text;
      line.style.cssText = `${PILL};display:flex;align-items:center;gap:12px;width:max-content;max-width:calc(100% - 32px);left:50%;bottom:20px;transform:translateX(-50%);border-radius:28px;padding:${end ? "8px 8px 8px 20px" : "13px 20px"};pointer-events:auto`;
      if (end) {
        const button = document.createElement("button");
        button.textContent = "Done";
        button.style.cssText = "all:unset;box-sizing:border-box;min-height:44px;padding:0 20px;border-radius:22px;background:#fff;color:#002571;font:inherit;line-height:44px;cursor:pointer";
        button.onclick = end;
        line.append(button);
      }
      bar.replaceChildren(line);
    },
    clear() {
      drawn.replaceChildren();
      bar.replaceChildren();
      voice.textContent = "";
      if (layer.hidePopover && layer.matches(":popover-open")) layer.hidePopover();
      host.remove();
    },
  };
}
