// Thread's small window that asks for an AI app (#117.6, agentAsk.js): over the other windows at the bottom
// right of the screen the user is on. It never takes the keyboard by itself, so what the user is typing
// goes on; a press on it does, and the user check needs that. It exists only while there is something to
// ask and shows once its page says how high it is. An AI app can take its call back at once and send the
// next one, so a window is not made for the first moment and never more often than one in APART_MS.
const WIDTH = 384, MARGIN = 18, MAX_HEIGHT = 900;
const ROUTE = "/agent-ask";
const SOON_MS = 50, APART_MS = 1000;
// A page that says nothing for this long is broken. It gets another window this often, until there is
// nothing to ask for once.
const DRAWN_MS = 15000, MAX_BROKEN = 2;

class AgentAskWindow {
  // open(route, properties, role): WindowService.invokeWindow; screen: Electron's.
  // ended(): the user closed it some other way (Alt+F4).
  constructor({ open, screen, ended }) { Object.assign(this, { open, screen, ended, window: null, height: 0, made: -Infinity, broke: 0 }); }

  // Something is to be shown, or (false) nothing any more.
  update(wanted) {
    if (!wanted) return this.close();
    if (this.window) return this.tell();
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try { this.make(); } catch { /* the AI app hears that nobody answered; the next question tries again */ }
    }, Math.max(SOON_MS, this.made + APART_MS - performance.now()));
  }
  make() {
    this.made = performance.now();
    const { workArea } = this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());
    this.area = workArea;
    this.height = 0;
    // The window has room for its shadow around it, which is see-through.
    const window = this.window = this.open(ROUTE, {
      show: false, frame: false, transparent: true, hasShadow: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, title: "Thread", ...this.bounds(200),
    }, "ask");
    window.on("closed", () => { if (this.window === window) { this.window = null; clearTimeout(this.drawn); this.ended(); } });
    window.webContents.on("render-process-gone", () => this.broken(window));
    window.webContents.on("did-fail-load", () => this.broken(window));
    this.drawn = setTimeout(() => this.broken(window), DRAWN_MS);
  }
  // Without this nobody would be asked any more, or a window that cannot be seen would stay in the way.
  broken(window) {
    if (!window || this.window !== window) return;
    this.window = null;
    clearTimeout(this.drawn);
    if (!window.isDestroyed()) window.destroy();
    if (++this.broke <= MAX_BROKEN) this.update(true);
  }
  // In the corner; later the lower edge stays where it is, also when the user has moved the window.
  bounds(height, now = null) {
    const area = now ? this.screen.getDisplayMatching(now).workArea : this.area, whole = Math.min(height, MAX_HEIGHT, area.height - 2 * MARGIN) + 2 * MARGIN, width = WIDTH + 2 * MARGIN;
    if (now) return { width, height: whole, x: now.x, y: Math.max(area.y, now.y + now.height - whole) };
    return { width, height: whole, x: area.x + area.width - width, y: area.y + area.height - whole };
  }
  // The page is drawn and this high; 0: it could not be drawn.
  fit(height) {
    if (height === 0) return this.broken(this.window);
    if (!this.window || !Number.isFinite(height) || height < 40) return;
    const next = Math.ceil(height), first = !this.height;
    if (next !== this.height) this.window.setBounds(this.bounds(this.height = next, first ? null : this.window.getBounds()));
    if (!first) return;
    clearTimeout(this.drawn);
    this.window.showInactive();
  }
  tell() { if (!this.window.isDestroyed()) this.window.webContents.send("agent/ask", null, { success: true, data: { changed: true } }); }
  close() {
    const { window } = this;
    clearTimeout(this.timer);
    clearTimeout(this.drawn);
    Object.assign(this, { window: null, timer: null, broke: 0 });
    if (window && !window.isDestroyed()) window.destroy();
  }
  is(contents) { return !!this.window && !this.window.isDestroyed() && this.window.webContents === contents; }
}

module.exports = { AgentAskWindow, WIDTH, MARGIN };
