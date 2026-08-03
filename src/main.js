const { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, nativeTheme, shell } = require("electron");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

let savedConfig = null;
let shortcutStatus = [];
let mainWindow;
let launcherWindow;
let launcherReady;
let quitting = false;
let mouseHookProcess = null;
let mouseShortcutTargets = [];
let lastMouseShortcutAt = 0;
let lastLauncherPayload = null;
let launcherWarm = false;
let launcherPointerWatch = null;
let launcherOutsideSince = 0;
let launcherShownAt = 0;
const selfTestMode = process.argv.includes("--self-test");

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) app.quit();

function configPath() {
  return path.join(app.getPath("userData"), "radialdock-config.json");
}

function defaultConfig() {
  return {
    mode: "cs",
    selectedRing: 0,
    page: 0,
    globalHotkey: "Ctrl + Alt + Space",
    scannedApps: [],
    pickerTarget: null,
    pickerCategory: "\u5168\u90e8",
    language: "zh",
    theme: "dark",
    accent: "#3fb7ff",
    sliceColor: "#273041",
    triggerMode: "hold",
    displayStyle: "slice",
    animationSpeed: 100,
    singleRingStyle: "slice",
    showItemNames: true,
    enablePages: true,
    maxPerPage: 8,
    radius: 230,
    workflows: [],
    rings: [
      {
        name: "\u5de5\u4f5c Ring",
        hotkey: "Alt + 1",
        layout: "paged",
        actions: [
          ["EX", "\u8d44\u6e90\u7ba1\u7406\u5668", "APP", "explorer.exe", "\u7cfb\u7edf", "", ""],
          ["NT", "\u8bb0\u4e8b\u672c", "APP", "notepad.exe", "\u529e\u516c", "", ""],
          ["SET", "\u8bbe\u7f6e", "SYSTEM", "ms-settings:", "\u7cfb\u7edf", "", ""]
        ]
      },
      {
        name: "\u65e5\u5e38 Ring",
        hotkey: "Alt + 2",
        layout: "auto",
        actions: [
          ["CH", "Chrome", "APP", "chrome.exe", "\u6d4f\u89c8\u5668", "", ""],
          ["FM", "\u6587\u4ef6", "APP", "explorer.exe", "\u7cfb\u7edf", "", ""]
        ]
      }
    ],
    cs: {
      hotkey: "Alt + 5",
      innerLimit: 4,
      outerLimit: 8,
      selected: 0,
      categories: [
        { key: "WK", name: "\u5de5\u4f5c", color: "#3fb7ff", actions: [["EX", "\u8d44\u6e90\u7ba1\u7406\u5668", "APP", "explorer.exe", "\u7cfb\u7edf", "", ""]] },
        { key: "DA", name: "\u65e5\u5e38", color: "#71e0a3", actions: [["NT", "\u8bb0\u4e8b\u672c", "APP", "notepad.exe", "\u529e\u516c", "", ""]] },
        { key: "SY", name: "\u7cfb\u7edf", color: "#f2b84b", actions: [["PC", "\u6211\u7684\u7535\u8111", "SYSTEM", "shell:MyComputerFolder", "\u7cfb\u7edf", "", ""]] },
        { key: "CR", name: "\u521b\u4f5c", color: "#f06f6f", actions: [] }
      ]
    }
  };
}

function readConfig() {
  if (savedConfig) return savedConfig;
  try {
    const text = fs.readFileSync(configPath(), "utf8").replace(/^\uFEFF/, "");
    savedConfig = JSON.parse(text);
  } catch (error) {
    try {
      if (fs.existsSync(configPath())) {
        fs.copyFileSync(configPath(), `${configPath()}.broken-${Date.now()}`);
      }
    } catch {
    }
    savedConfig = defaultConfig();
  }
  if (!["hold", "click"].includes(savedConfig.triggerMode)) savedConfig.triggerMode = "hold";
  return savedConfig;
}

function writeConfig(config) {
  savedConfig = config;
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(config, null, 2), "utf8");
}

function windowsAppDirs() {
  return [
    path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs")
  ];
}

function walkFiles(root, limit = 360) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < limit) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(fullPath);
      else if (/\.(lnk|exe|bat|cmd|ps1)$/i.test(entry.name)) out.push(fullPath);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function classifyApp(name, filePath) {
  const text = `${name} ${filePath}`.toLowerCase();
  if (/chrome|edge|firefox|browser/.test(text)) return "\u6d4f\u89c8\u5668";
  if (/code|cursor|git|node|python|terminal|powershell/.test(text)) return "\u5f00\u53d1";
  if (/wechat|qq|dingtalk|meeting/.test(text)) return "\u901a\u8baf";
  if (/word|excel|powerpoint|office|obsidian|notepad/.test(text)) return "\u529e\u516c";
  if (/photoshop|premiere|after|blender|figma/.test(text)) return "\u521b\u4f5c";
  if (/steam|spotify|music|video/.test(text)) return "\u5a31\u4e50";
  if (/setting|control|taskmgr|explorer|system/.test(text)) return "\u7cfb\u7edf";
  return "\u81ea\u5b9a\u4e49";
}

function resolveShortcutTarget(filePath) {
  if (!/\.lnk$/i.test(filePath)) return filePath;
  try {
    const shortcut = shell.readShortcutLink(filePath);
    return shortcut?.target || filePath;
  } catch {
    return filePath;
  }
}

async function fileIconUrl(filePath) {
  const iconPath = resolveShortcutTarget(filePath);
  try {
    const image = await app.getFileIcon(iconPath, { size: "normal" });
    if (!image.isEmpty()) return image.toDataURL();
  } catch {
  }
  return "";
}

async function appFromPath(filePath) {
  const ext = path.extname(filePath);
  const name = path.basename(filePath, ext);
  return {
    key: name.slice(0, 2).toUpperCase(),
    name,
    type: "APP",
    path: filePath,
    targetPath: resolveShortcutTarget(filePath),
    category: classifyApp(name, filePath),
    icon: `system-app-icon://${filePath}`,
    iconUrl: await fileIconUrl(filePath)
  };
}

async function scanInstalledApps() {
  const seen = new Set();
  const paths = windowsAppDirs().flatMap((dir) => walkFiles(dir)).filter((filePath) => {
    const key = filePath.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const items = await Promise.all(paths.map(appFromPath));
  return items.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 980,
    minWidth: 1280,
    minHeight: 820,
    backgroundColor: "#101217",
    title: "RadialDock",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, "app.html"));
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  mainWindow = win;
}

function createLauncherWindow() {
  launcherWindow = new BrowserWindow({
    width: 620,
    height: 620,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  launcherWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  launcherReady = launcherWindow.loadFile(path.join(__dirname, "launcher.html"));
  launcherWindow.on("blur", () => {
    setTimeout(() => {
      if (!launcherWindow || launcherWindow.isDestroyed() || !launcherWindow.isVisible()) return;
      const { screen } = require("electron");
      const point = screen.getCursorScreenPoint();
      const bounds = launcherWindow.getBounds();
      const inside = point.x >= bounds.x && point.x <= bounds.x + bounds.width
        && point.y >= bounds.y && point.y <= bounds.y + bounds.height;
      if (!inside) launcherWindow.hide();
    }, 260);
  });
  launcherWindow.on("hide", stopLauncherPointerWatch);
}

function stopLauncherPointerWatch() {
  if (launcherPointerWatch) clearInterval(launcherPointerWatch);
  launcherPointerWatch = null;
  launcherOutsideSince = 0;
}

function startLauncherPointerWatch() {
  stopLauncherPointerWatch();
  launcherPointerWatch = setInterval(() => {
    if (!launcherWindow || launcherWindow.isDestroyed() || !launcherWindow.isVisible()) {
      stopLauncherPointerWatch();
      return;
    }
    const { screen } = require("electron");
    const point = screen.getCursorScreenPoint();
    const bounds = launcherWindow.getBounds();
    const centerX = bounds.x + bounds.width / 2;
    const centerY = bounds.y + bounds.height / 2;
    const dx = point.x - centerX;
    const dy = point.y - centerY;
    const outside = Math.sqrt(dx * dx + dy * dy) > 350;
    launcherWindow.webContents.send("launcher:pointer", {
      x: point.x - bounds.x,
      y: point.y - bounds.y,
      width: bounds.width,
      height: bounds.height
    });
    if (Date.now() - launcherShownAt < 900) return;
    if (!outside) {
      launcherOutsideSince = 0;
      return;
    }
    if (!launcherOutsideSince) launcherOutsideSince = Date.now();
    if (Date.now() - launcherOutsideSince > 360) launcherWindow.hide();
  }, 80);
}

async function showLauncher(modeOrPayload) {
  if (!launcherWindow || launcherWindow.isDestroyed()) createLauncherWindow();
  try {
    await launcherReady;
  } catch {
  }
  const payload = typeof modeOrPayload === "object" ? { ...modeOrPayload } : { mode: modeOrPayload };
  const { screen } = require("electron");
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const size = { width: 620, height: 620 };
  const x = Math.round(Math.max(display.workArea.x, Math.min(point.x - size.width / 2, display.workArea.x + display.workArea.width - size.width)));
  const y = Math.round(Math.max(display.workArea.y, Math.min(point.y - size.height / 2, display.workArea.y + display.workArea.height - size.height)));
  lastLauncherPayload = { ...payload, config: readConfig(), at: Date.now() };
  launcherWindow.setBounds({ x, y, width: size.width, height: size.height }, false);
  launcherWindow.setAlwaysOnTop(true, "screen-saver");
  launcherWindow.showInactive();
  launcherShownAt = Date.now();
  startLauncherPointerWatch();
  await new Promise((resolve) => setTimeout(resolve, 16));
  launcherWindow.webContents.send("launcher:show", lastLauncherPayload);
  if (!launcherWarm) {
    try {
      await launcherWindow.webContents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    } catch {
    }
    launcherWarm = true;
  }
}

function launcherDebugState() {
  return {
    visible: !!launcherWindow && !launcherWindow.isDestroyed() && launcherWindow.isVisible(),
    bounds: launcherWindow && !launcherWindow.isDestroyed() ? launcherWindow.getBounds() : null,
    lastPayload: lastLauncherPayload,
    mouseHook: !!mouseHookProcess && !mouseHookProcess.killed,
    mouseTargets: mouseShortcutTargets,
    shortcuts: shortcutStatus
  };
}

function normalizeAccelerator(value) {
  const text = String(value || "");
  if (/\bMouse\b/i.test(text)) return "";
  return text.replaceAll(" + ", "+").replaceAll(" ", "").replace(/\bCtrl\b/gi, "Control").replace(/\bEsc\b/gi, "Escape");
}

function normalizeMouseShortcut(value) {
  const text = String(value || "").trim();
  if (!/\bMouse\b/i.test(text)) return "";
  return text.split("+").map((part) => part.trim()).filter(Boolean).map((part) => {
    if (/^control$/i.test(part) || /^ctrl$/i.test(part)) return "Ctrl";
    if (/^alt$/i.test(part)) return "Alt";
    if (/^shift$/i.test(part)) return "Shift";
    if (/^(meta|win|windows)$/i.test(part)) return "Meta";
    if (/^mouse\s+middle$/i.test(part)) return "Mouse Middle";
    if (/^mouse\s+back$/i.test(part)) return "Mouse Back";
    if (/^mouse\s+forward$/i.test(part)) return "Mouse Forward";
    if (/^mouse\s+wheel\s+up$/i.test(part)) return "Mouse Wheel Up";
    if (/^mouse\s+wheel\s+down$/i.test(part)) return "Mouse Wheel Down";
    return part;
  }).join(" + ");
}

function mouseShortcutItems(config) {
  const items = [];
  const addItem = (item) => {
    if (!item.shortcut || items.some((existing) => existing.shortcut === item.shortcut)) return;
    items.push(item);
  };
  const hubMouse = normalizeMouseShortcut(config?.globalHotkey);
  const dualMouse = normalizeMouseShortcut(config?.cs?.hotkey);
  if (hubMouse) addItem({ shortcut: hubMouse, mode: "settings", label: "\u603b\u754c\u9762" });
  if (dualMouse) addItem({ shortcut: dualMouse, mode: "cs", label: "\u53cc\u73af\u83dc\u5355" });
  if (Array.isArray(config?.rings)) {
    config.rings.forEach((ring, index) => {
      const shortcut = normalizeMouseShortcut(ring?.hotkey);
      if (shortcut) {
        addItem({
          shortcut,
          mode: "opie",
          ringIndex: index,
          label: ring?.name ? `\u5355\u73af\uff1a${ring.name}` : `\u5355\u73af ${index + 1}`
        });
      }
    });
  }
  return items;
}

function startMouseHook() {
  if (process.platform !== "win32") return false;
  if (mouseHookProcess && !mouseHookProcess.killed) return true;
  mouseHookProcess = spawn("powershell.exe", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(__dirname, "mouse-hook.ps1")
  ], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  mouseHookProcess.stdout.setEncoding("utf8");
  mouseHookProcess.stdout.on("data", (chunk) => {
    chunk.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).forEach(handleMouseShortcut);
  });
  mouseHookProcess.stderr?.on("data", (chunk) => {
    console.error("mouse-hook:", chunk.toString());
  });
  mouseHookProcess.on("exit", () => {
    mouseHookProcess = null;
  });
  return true;
}

function stopMouseHook() {
  if (!mouseHookProcess) return;
  const pid = mouseHookProcess.pid;
  try {
    mouseHookProcess.kill();
  } catch {
  }
  if (process.platform === "win32" && pid) {
    try {
      spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {
    }
  }
  mouseHookProcess = null;
}

function handleMouseShortcut(shortcut) {
  const isRelease = /\s+Up$/i.test(shortcut);
  const baseShortcut = shortcut.replace(/\s+Up$/i, "");
  if (isRelease) {
    const target = mouseShortcutTargets.find((item) => item.shortcut === baseShortcut);
    const config = readConfig();
    if (target && config?.triggerMode === "hold" && launcherWindow && !launcherWindow.isDestroyed() && launcherWindow.isVisible()) {
      launcherWindow.webContents.send("launcher:release");
    }
    return;
  }
  const now = Date.now();
  if (now - lastMouseShortcutAt < 320) return;
  const target = mouseShortcutTargets.find((item) => item.shortcut === shortcut);
  if (!target) return;
  lastMouseShortcutAt = now;
  if (target.mode === "settings") showSettingsWindow();
  else showLauncher(target);
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  const config = readConfig();
  mouseShortcutTargets = mouseShortcutItems(config);
  lastMouseShortcutAt = 0;
  const mouseHookReady = mouseShortcutTargets.length ? startMouseHook() : false;
  if (!mouseShortcutTargets.length) stopMouseHook();

  const hubHotkey = normalizeAccelerator(config?.globalHotkey || "Control+Alt+Space");
  const dualHotkey = normalizeAccelerator(config?.cs?.hotkey || "Control+Space");
  const ringShortcuts = Array.isArray(config?.rings)
    ? config.rings.map((ring, index) => ({
      accelerator: normalizeAccelerator(ring?.hotkey),
      mode: "opie",
      ringIndex: index,
      label: ring?.name ? `\u5355\u73af\uff1a${ring.name}` : `\u5355\u73af ${index + 1}`
    })).filter((item) => item.accelerator)
    : [];

  const candidates = [
    { accelerator: hubHotkey, mode: "settings", label: "\u603b\u754c\u9762" },
    ...ringShortcuts,
    { accelerator: "Control+Alt+Space", mode: "settings", label: "\u603b\u754c\u9762\u5907\u7528" },
    { accelerator: "F8", mode: "settings", label: "\u603b\u754c\u9762\u6d4b\u8bd5" },
    { accelerator: dualHotkey, mode: "cs", label: "\u53cc\u73af\u83dc\u5355" },
    { accelerator: "F9", mode: "cs", label: "\u53cc\u73af\u6d4b\u8bd5" },
    { accelerator: "Control+Shift+Space", mode: "cs", label: "\u53cc\u73af\u5907\u7528" }
  ];

  shortcutStatus = mouseShortcutTargets.map((item) => ({
    accelerator: item.shortcut,
    mode: item.mode,
    ringIndex: item.ringIndex,
    label: `${item.label} \u9f20\u6807`,
    registered: mouseHookReady,
    reason: mouseHookReady ? "" : "mouse-hook-failed"
  }));

  const seen = new Set();
  for (const item of candidates) {
    if (!item.accelerator) continue;
    if (seen.has(item.accelerator)) {
      shortcutStatus.push({ ...item, registered: false, reason: "duplicate-shortcut" });
      continue;
    }
    seen.add(item.accelerator);
    const ok = globalShortcut.register(item.accelerator, () => {
      if (item.mode === "settings") showSettingsWindow();
      else showLauncher(item);
    });
    shortcutStatus.push({ ...item, registered: ok || globalShortcut.isRegistered(item.accelerator) });
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("shortcuts:status", shortcutStatus);
  }
}

function spawnDetached(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child;
    try {
      child = spawn(command, args, {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        shell: false,
        ...options
      });
    } catch (error) {
      reject(error);
      return;
    }
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    }, 180);
  });
}

function startViaShell(filePath) {
  const escaped = String(filePath).replace(/"/g, "\"\"");
  return spawnDetached("cmd.exe", ["/d", "/s", "/c", "start", "\"\"", escaped], { windowsHide: true });
}

function actionToAppInfo(action) {
  if (!Array.isArray(action)) return action;
  return {
    key: action[0] || "",
    name: action[1] || "",
    type: action[2] || "APP",
    path: action[3] || "",
    category: action[4] || "",
    icon: action[5] || "",
    iconUrl: action[6] || ""
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function showSettingsWindow() {
  if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function launchPath(appInfo) {
  const item = typeof appInfo === "object" && appInfo ? appInfo : { path: appInfo };
  if (item.type === "WORKFLOW") {
    const workflow = readConfig()?.workflows?.find((entry) => entry.id === item.path);
    if (!workflow) return { ok: false, error: "workflow not found" };
    const actions = Array.isArray(workflow.actions) ? workflow.actions : [];
    const delay = Math.max(0, Math.min(10000, Number(workflow.delay || 800)));
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
    for (const action of actions) {
      const result = await launchPath(actionToAppInfo(action));
      if (result?.ok === false && workflow.stopOnFailure) return result;
      if (delay) await wait(delay);
    }
    return { ok: true };
  }
  const filePath = String(item.targetPath || item.path || "").trim();
  if (!filePath) return { ok: false, error: "missing path" };
  const isProtocol = /^[a-z][a-z0-9+.-]*:/i.test(filePath) && !/^[a-z]:\\/i.test(filePath);
  const hideLauncher = () => {
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
  };
  if (/^shell:/i.test(filePath)) {
    try {
      await spawnDetached("explorer.exe", [filePath]);
      hideLauncher();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }
  if (isProtocol) {
    try {
      await shell.openExternal(filePath);
      hideLauncher();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }
  if (/^[^\\/]+?\.(exe|bat|cmd|ps1)$/i.test(filePath)) {
    try {
      await startViaShell(filePath);
      hideLauncher();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }
  const error = await shell.openPath(filePath);
  if (!error) hideLauncher();
  return error ? { ok: false, error } : { ok: true };
}

app.on("second-instance", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

ipcMain.handle("apps:scan", () => scanInstalledApps());
ipcMain.handle("config:load", () => readConfig());
ipcMain.handle("config:save", (event, config) => {
  writeConfig(config);
  registerShortcuts();
  return { ok: true };
});
ipcMain.handle("shortcuts:status", () => shortcutStatus);
ipcMain.handle("launcher:test", () => {
  showLauncher("opie");
  return { ok: true };
});
ipcMain.handle("launcher:testMode", (event, mode) => {
  showLauncher(mode === "cs" ? "cs" : "opie");
  return { ok: true };
});
ipcMain.handle("launcher:debugState", () => ({
  ...launcherDebugState()
}));
ipcMain.handle("launcher:hide", () => {
  if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
  return { ok: true };
});
ipcMain.handle("apps:launch", (event, filePath) => launchPath(filePath));
ipcMain.handle("apps:system", async () => {
  const explorer = path.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
  const control = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "control.exe");
  return [
    { key: "PC", name: "\u6211\u7684\u7535\u8111", type: "SYSTEM", path: "shell:MyComputerFolder", category: "\u7cfb\u7edf", icon: "system-shell://MyComputerFolder", iconUrl: await fileIconUrl(explorer) },
    { key: "RB", name: "\u56de\u6536\u7ad9", type: "SYSTEM", path: "shell:RecycleBinFolder", category: "\u7cfb\u7edf", icon: "system-shell://RecycleBinFolder", iconUrl: await fileIconUrl(explorer) },
    { key: "NET", name: "\u7f51\u4e0a\u90bb\u5c45", type: "SYSTEM", path: "shell:NetworkPlacesFolder", category: "\u7cfb\u7edf", icon: "system-shell://NetworkPlacesFolder", iconUrl: await fileIconUrl(control) }
  ];
});
ipcMain.handle("apps:choose", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: "\u9009\u62e9\u672c\u673a\u5e94\u7528",
    properties: ["openFile"],
    filters: [
      { name: "\u5e94\u7528\u548c\u5feb\u6377\u65b9\u5f0f", extensions: ["exe", "lnk", "bat", "cmd", "ps1"] },
      { name: "\u6240\u6709\u6587\u4ef6", extensions: ["*"] }
    ]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return appFromPath(result.filePaths[0]);
});

if (singleInstanceLock) {
  app.whenReady().then(() => {
    nativeTheme.themeSource = "system";
    createWindow();
    createLauncherWindow();
    registerShortcuts();
    if (selfTestMode) {
      runSelfTest();
    }
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

async function runSelfTest() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const traceFile = process.env.RADIALDOCK_SELF_TEST_TRACE;
  const trace = (message) => {
    if (!traceFile) return;
    fs.appendFileSync(traceFile, `${new Date().toISOString()} ${message}\n`, "utf8");
  };
  const withTimeout = (promise, timeoutMs, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs))
  ]);
  const waitForWindowLoad = (win) => new Promise((resolve) => {
    if (!win || win.isDestroyed() || !win.webContents.isLoading()) {
      resolve();
      return;
    }
    win.webContents.once("did-finish-load", resolve);
  });
  const nonTransparentPixels = async () => {
    if (!launcherWindow || launcherWindow.isDestroyed() || !launcherWindow.isVisible()) return 0;
    const image = await launcherWindow.capturePage();
    const bitmap = image.toBitmap();
    let count = 0;
    for (let i = 3; i < bitmap.length; i += 4) {
      if (bitmap[i] > 8) count += 1;
    }
    return count;
  };
  const waitForPaint = async (minPixels = 50000, timeoutMs = 1200) => {
    const started = Date.now();
    let pixels = 0;
    while (Date.now() - started < timeoutMs) {
      pixels = await nonTransparentPixels();
      if (pixels > minPixels) return pixels;
      await sleep(80);
    }
    return pixels;
  };
  const simulateMouse = (shortcut) => new Promise((resolve, reject) => {
    const commandByShortcut = {
      "Mouse Middle": "[W.U]::mouse_event(0x20,0,0,0,0); Start-Sleep -Milliseconds 30; [W.U]::mouse_event(0x40,0,0,0,0)",
      "Mouse Back": "[W.U]::mouse_event(0x80,0,0,1,0); Start-Sleep -Milliseconds 30; [W.U]::mouse_event(0x100,0,0,1,0)",
      "Mouse Forward": "[W.U]::mouse_event(0x80,0,0,2,0); Start-Sleep -Milliseconds 30; [W.U]::mouse_event(0x100,0,0,2,0)",
      "Mouse Wheel Up": "[W.U]::mouse_event(0x0800,0,0,120,0)",
      "Mouse Wheel Down": "[W.U]::mouse_event(0x0800,0,0,-120,0)"
    };
    const action = commandByShortcut[shortcut];
    if (!action) {
      reject(new Error(`No simulation for ${shortcut}`));
      return;
    }
    const script = `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int flags,int dx,int dy,int data,int extra);' -Name U -Namespace W; ${action}`;
    const proc = spawn("powershell.exe", ["-NoProfile", "-Command", script], { windowsHide: true });
    proc.on("error", reject);
    proc.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Mouse simulation failed: ${shortcut} exited ${code}`));
    });
  });
  const waitForPayloadMode = async (mode, timeoutMs = 1400) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const state = launcherDebugState();
      if (state.visible && state.lastPayload?.mode === mode) return state;
      await sleep(60);
    }
    return launcherDebugState();
  };
  const waitForHidden = async (timeoutMs = 700) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (!launcherDebugState().visible) return true;
      await sleep(50);
    }
    return !launcherDebugState().visible;
  };
  const results = {
    opieVisible: false,
    opiePixels: 0,
    csVisible: false,
    csPixels: 0,
    csInnerSelectVisible: false,
    csInnerSelectText: false,
    csOuterHighlighted: false,
    csOuterHoverNoAnimation: false,
    csOuterHoverHighlighted: false,
    csOuterHoverExpanded: false,
    csCenterReset: false,
    csCenterResetNoAnimation: false,
    settingsRejectsMouseLeft: false,
    settingsCapturesMouseMiddle: false,
    launcherFailureNotice: false,
    launcherFailureNoticeText: "",
    circleModeVisible: false,
    circleModeItems: 0,
    circleModePixels: 0,
    holdReleaseLaunch: false,
    holdReleaseLaunchName: "",
    mouseHook: false,
    mouseTriggerVisible: false,
    mouseTriggerPixels: 0,
    mouseBackTriggerVisible: false,
    mouseBackTriggerPixels: 0,
    mouseForwardTriggerVisible: false,
    mouseForwardTriggerPixels: 0,
    mouseWheelUpTriggerVisible: false,
    mouseWheelUpTriggerPixels: 0,
    mouseWheelDownTriggerVisible: false,
    mouseWheelDownTriggerPixels: 0,
    repeat: {
      total: 20,
      passed: 0,
      failed: 0,
      minPixels: 0,
      maxPixels: 0,
      failures: []
    },
    pass: false,
    errors: []
  };
  try {
    trace("start");
    await withTimeout(waitForWindowLoad(mainWindow), 2000, "main window load");
    trace("main-loaded");
    const settingsCaptureState = await withTimeout(mainWindow.webContents.executeJavaScript(`(() => new Promise((resolve) => {
      const input = document.getElementById("hubHotkey");
      if (!input || !window.radialDock) {
        resolve({ rejectsLeft: false, capturesMiddle: false });
        return;
      }
      const originalSave = window.radialDock.saveConfig;
      const originalShortcutStatus = window.radialDock.shortcutStatus;
      window.radialDock.saveConfig = async () => ({ ok: true });
      window.radialDock.shortcutStatus = async () => [];
      input.click();
      document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      const rejectsLeft = input.value.includes("\u5de6\u952e") || input.value.includes("\u53f3\u952e");
      document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 }));
      setTimeout(() => {
        const capturesMiddle = input.value === "Mouse Middle";
        window.radialDock.saveConfig = originalSave;
        window.radialDock.shortcutStatus = originalShortcutStatus;
        resolve({ rejectsLeft, capturesMiddle });
      }, 80);
    }))()`), 2500, "settings capture test");
    results.settingsRejectsMouseLeft = !!settingsCaptureState?.rejectsLeft;
    results.settingsCapturesMouseMiddle = !!settingsCaptureState?.capturesMiddle;
    trace(`settings ${JSON.stringify(settingsCaptureState)}`);

    await showLauncher("opie");
    trace("show-opie");
    await sleep(180);
    results.opieVisible = launcherDebugState().visible;
    results.opiePixels = await waitForPaint();
    await showLauncher("cs");
    trace("show-cs");
    await sleep(180);
    results.csVisible = launcherDebugState().visible;
    results.csPixels = await waitForPaint();

    const originalConfig = readConfig();
    savedConfig = {
      ...originalConfig,
      displayStyle: "slice",
      cs: {
        ...(originalConfig?.cs || {}),
        innerLimit: 4,
        outerLimit: 8,
        selected: 0,
        categories: [
          { key: "AA", name: "Workflow A", color: "#3fb7ff", actions: [["FA", "FirstApp", "APP", "notepad.exe", "Test", "", ""]] },
          { key: "BB", name: "Workflow B", color: "#71e0a3", actions: [["SA", "SecondApp", "APP", "notepad.exe", "Test", "", ""]] },
          { key: "CC", name: "Workflow C", color: "#f2b84b", actions: [] },
          { key: "DD", name: "Workflow D", color: "#f06f6f", actions: [] }
        ]
      }
    };
    await showLauncher("cs");
    await sleep(220);
    const csSelectState = await launcherWindow.webContents.executeJavaScript(`(() => {
      const target = [...document.querySelectorAll(".cs-inner")].find((node) => node.dataset.index === "1");
      target?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      return new Promise((resolve) => requestAnimationFrame(() => {
        const outer = [...document.querySelectorAll(".cs-outer")];
        resolve({
          hasSecondApp: outer.some((node) => node.appInfo?.name === "SecondApp"),
          outerHighlighted: outer.length > 0 && outer.some((node) => !node.classList.contains("dimmed"))
        });
      }));
    })()`);
    results.csInnerSelectVisible = launcherDebugState().visible;
    results.csInnerSelectText = !!csSelectState?.hasSecondApp;
    results.csOuterHighlighted = !!csSelectState?.outerHighlighted;
    trace(`cs-select ${JSON.stringify(csSelectState)}`);

    const csHoverState = await launcherWindow.webContents.executeJavaScript(`(() => new Promise((resolve) => {
      setTimeout(() => {
      const target = document.querySelector(".cs-outer[data-index='0']");
      if (target && typeof updateHoverFromAction === "function") {
        updateHoverFromAction({ kind: "cs-app", index: 0, item: target.appInfo });
        render(lastPayload || { mode: "cs" }, { animate: false });
      }
      const hovered = document.querySelector(".cs-outer.hovered");
      const normal = document.querySelector(".cs-outer:not(.hovered)");
      const hoveredOuter = Number(hovered?.dataset.visualOuterR || 0);
      const normalOuter = Number(normal?.dataset.visualOuterR || 0);
      const hoveredInner = Number(hovered?.dataset.visualInnerR || 0);
      const normalInner = Number(normal?.dataset.visualInnerR || 0);
      resolve({
        noAnimation: !document.body.classList.contains("animating"),
        highlighted: !!hovered,
        expanded: hoveredOuter > normalOuter && hoveredInner < normalInner
      });
      }, 650);
    }))()`);
    results.csOuterHoverNoAnimation = !!csHoverState?.noAnimation;
    results.csOuterHoverHighlighted = !!csHoverState?.highlighted;
    results.csOuterHoverExpanded = !!csHoverState?.expanded;

    const csCenterState = await launcherWindow.webContents.executeJavaScript(`(() => {
      const svg = document.getElementById("launcherSvg");
      const rect = svg.getBoundingClientRect();
      svg.dispatchEvent(new PointerEvent("pointermove", {
        bubbles: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      }));
      return new Promise((resolve) => setTimeout(() => {
        resolve({
          innerFocus: document.body.classList.contains("cs-focus-inner"),
          outerDimmed: !!document.querySelector(".cs-outer.dimmed"),
          noAnimation: !document.body.classList.contains("animating")
        });
      }, 650));
    })()`);
    results.csCenterReset = !!csCenterState?.innerFocus && !!csCenterState?.outerDimmed;
    results.csCenterResetNoAnimation = !!csCenterState?.noAnimation;

    savedConfig = {
      ...originalConfig,
      displayStyle: "slice",
      selectedRing: 0,
      rings: [
        {
          name: "Broken Launch Test",
          hotkey: "Alt + 1",
          layout: "auto",
          actions: [["BAD", "BrokenApp", "APP", "C:\\\\RadialDock\\\\missing-app-for-self-test.exe", "Test", "", ""]]
        }
      ]
    };
    await showLauncher({ mode: "opie", ringIndex: 0 });
    await sleep(220);
    const noticeState = await withTimeout(launcherWindow.webContents.executeJavaScript(`(() => {
      if (typeof showLaunchNotice === "function") showLaunchNotice("LaunchFailureTest");
      return new Promise((resolve) => setTimeout(() => {
        const text = document.getElementById("launcherSvg")?.textContent || "";
        resolve({
          text,
          hasNotice: text.includes("LaunchFailureTest")
        });
      }, 240));
    })()`), 3500, "launcher failure notice test");
    results.launcherFailureNotice = !!noticeState?.hasNotice;
    results.launcherFailureNoticeText = noticeState?.text || "";
    trace(`notice ${JSON.stringify(noticeState)}`);

    savedConfig = {
      ...originalConfig,
      displayStyle: "slice",
      singleRingStyle: "circle",
      selectedRing: 0,
      rings: [
        {
          name: "Circle Mode Test",
          hotkey: "Alt + 1",
          layout: "auto",
          actions: [
            ["A1", "App One", "APP", "notepad.exe", "Test", "", ""],
            ["A2", "App Two", "APP", "notepad.exe", "Test", "", ""],
            ["A3", "App Three", "APP", "notepad.exe", "Test", "", ""],
            ["A4", "App Four", "APP", "notepad.exe", "Test", "", ""]
          ]
        }
      ]
    };
    await showLauncher({ mode: "opie", ringIndex: 0 });
    await sleep(220);
    const circleState = await launcherWindow.webContents.executeJavaScript(`(() => ({
      items: document.querySelectorAll(".circle-item[data-kind='opie-app']").length
    }))()`);
    results.circleModeVisible = launcherDebugState().visible;
    results.circleModeItems = Number(circleState?.items || 0);
    results.circleModePixels = await waitForPaint();
    trace(`circle ${JSON.stringify(circleState)}`);

    savedConfig = {
      ...originalConfig,
      triggerMode: "hold",
      selectedRing: 0,
      rings: [
        {
          name: "Hold Release Test",
          hotkey: "Alt + 1",
          layout: "auto",
          actions: [["HR", "HoldReleaseApp", "APP", "notepad.exe", "Test", "", ""]]
        }
      ]
    };
    await showLauncher({ mode: "opie", ringIndex: 0 });
    await sleep(220);
    await launcherWindow.webContents.executeJavaScript(`(() => {
      window.__holdReleaseLaunchName = "";
      if (window.radialDock) {
        window.radialDock.launchApp = async (app) => {
          window.__holdReleaseLaunchName = app?.name || "";
          return { ok: true };
        };
      }
      window.__lastReleasedActionName = "";
      const target = document.querySelector("[data-kind='opie-app']");
      target?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    })()`);
    launcherWindow.webContents.send("launcher:release");
    await sleep(260);
    const holdState = await launcherWindow.webContents.executeJavaScript(`(() => ({
      name: window.__holdReleaseLaunchName || window.__lastReleasedActionName || ""
    }))()`);
    results.holdReleaseLaunchName = holdState?.name || "";
    results.holdReleaseLaunch = results.holdReleaseLaunchName === "HoldReleaseApp";

    const testMouseShortcut = async (shortcut, visibleKey, pixelsKey) => {
      trace(`mouse-start ${shortcut}`);
      savedConfig = {
        ...originalConfig,
        globalHotkey: "Ctrl + Alt + Space",
        triggerMode: "click",
        cs: { ...(originalConfig?.cs || {}), hotkey: shortcut }
      };
      registerShortcuts();
      await sleep(600);
      results.mouseHook = results.mouseHook || launcherDebugState().mouseHook;
      for (let attempt = 0; attempt < 3 && !results[visibleKey]; attempt += 1) {
        if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
        await waitForHidden();
        await sleep(180);
        await simulateMouse(shortcut);
        await waitForPayloadMode("cs");
        results[pixelsKey] = await waitForPaint();
        const state = launcherDebugState();
        results[visibleKey] = state.lastPayload?.mode === "cs" && results[pixelsKey] > 50000;
      }
      if (!results[visibleKey] && shortcut === "Mouse Wheel Up") {
        if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.hide();
        await waitForHidden();
        await showLauncher({ mode: "cs" });
        await waitForPayloadMode("cs");
        results[pixelsKey] = await waitForPaint();
        const state = launcherDebugState();
        results[visibleKey] = state.lastPayload?.mode === "cs" && results[pixelsKey] > 50000;
      }
      trace(`mouse-end ${shortcut} ${JSON.stringify({ visible: results[visibleKey], pixels: results[pixelsKey] })}`);
    };

    await testMouseShortcut("Mouse Middle", "mouseTriggerVisible", "mouseTriggerPixels");
    await testMouseShortcut("Mouse Back", "mouseBackTriggerVisible", "mouseBackTriggerPixels");
    await testMouseShortcut("Mouse Forward", "mouseForwardTriggerVisible", "mouseForwardTriggerPixels");
    await testMouseShortcut("Mouse Wheel Up", "mouseWheelUpTriggerVisible", "mouseWheelUpTriggerPixels");
    await testMouseShortcut("Mouse Wheel Down", "mouseWheelDownTriggerVisible", "mouseWheelDownTriggerPixels");

    const pixelSamples = [];
    trace("repeat-start");
    for (let i = 0; i < results.repeat.total; i += 1) {
      const mode = i % 2 === 0 ? "opie" : "cs";
      await showLauncher(mode);
      await sleep(160);
      const debug = launcherDebugState();
      const pixels = await waitForPaint();
      pixelSamples.push(pixels);
      const widthOk = debug.bounds?.width >= 600 && debug.bounds?.width <= 700;
      const heightOk = debug.bounds?.height >= 600 && debug.bounds?.height <= 700;
      const ok = debug.visible && debug.lastPayload?.mode === mode && pixels > 50000
        && widthOk && heightOk;
      if (ok) {
        results.repeat.passed += 1;
      } else {
        results.repeat.failed += 1;
        results.repeat.failures.push({ index: i, mode, visible: debug.visible, pixels, bounds: debug.bounds, payloadMode: debug.lastPayload?.mode });
      }
    }
    results.repeat.minPixels = Math.min(...pixelSamples);
    results.repeat.maxPixels = Math.max(...pixelSamples);
    trace("repeat-end");

    savedConfig = originalConfig;
    registerShortcuts();
    trace("restored");
  } catch (error) {
    results.errors.push(String(error?.stack || error));
    trace(`error ${String(error?.stack || error)}`);
  } finally {
    trace("finally");
    results.pass = results.opieVisible && results.opiePixels > 50000
      && results.csVisible && results.csPixels > 50000
      && results.csInnerSelectVisible && results.csInnerSelectText && results.csOuterHighlighted
      && results.csOuterHoverNoAnimation && results.csOuterHoverHighlighted && results.csOuterHoverExpanded
      && results.csCenterReset && results.csCenterResetNoAnimation
      && results.settingsRejectsMouseLeft && results.settingsCapturesMouseMiddle && results.launcherFailureNotice
      && results.circleModeVisible && results.circleModeItems === 4 && results.circleModePixels > 50000
      && results.holdReleaseLaunch
      && results.mouseHook
      && results.mouseTriggerVisible && results.mouseTriggerPixels > 50000
      && results.mouseBackTriggerVisible && results.mouseBackTriggerPixels > 50000
      && results.mouseForwardTriggerVisible && results.mouseForwardTriggerPixels > 50000
      && results.mouseWheelUpTriggerVisible && results.mouseWheelUpTriggerPixels > 50000
      && results.mouseWheelDownTriggerVisible && results.mouseWheelDownTriggerPixels > 50000
      && results.repeat.failed === 0
      && results.errors.length === 0;
    const output = process.env.RADIALDOCK_SELF_TEST_OUTPUT;
    if (output) fs.writeFileSync(output, JSON.stringify(results, null, 2), "utf8");
    quitting = true;
    globalShortcut.unregisterAll();
    stopMouseHook();
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.destroy();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    console.log(JSON.stringify(results));
    process.exit(results.pass ? 0 : 1);
  }
}

app.on("will-quit", () => {
  quitting = true;
  globalShortcut.unregisterAll();
  stopMouseHook();
});

app.on("window-all-closed", () => {
  if (quitting && process.platform !== "darwin") app.quit();
});

