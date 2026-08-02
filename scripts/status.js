const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const appRoot = path.resolve(__dirname, "..");
const configPath = path.join(process.env.APPDATA || "", "radialdock-desktop", "radialdock-config.json");

function powershell(script) {
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true
  }).trim();
}

function readConfigStatus() {
  if (!fs.existsSync(configPath)) return { exists: false, jsonOk: false };
  const text = fs.readFileSync(configPath, "utf8");
  const clean = text.replace(/^\uFEFF/, "");
  const config = JSON.parse(clean);
  return {
    exists: true,
    jsonOk: true,
    bom: text.charCodeAt(0) === 0xfeff,
    globalHotkey: config.globalHotkey,
    csHotkey: config.cs?.hotkey,
    displayStyle: config.displayStyle,
    ringHotkeys: Array.isArray(config.rings) ? config.rings.map((ring) => ring.hotkey) : []
  };
}

function readRuntimeStatus() {
  const root = appRoot.replace(/'/g, "''");
  const mainWindows = powershell(`$appRoot='${root}'; (Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$appRoot*" -and $_.MainWindowTitle -eq 'RadialDock' } | Measure-Object).Count`);
  const electronProcesses = powershell(`$appRoot='${root}'; (Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$appRoot*" } | Measure-Object).Count`);
  const mouseHooks = powershell("(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*mouse-hook.ps1*' -and $_.CommandLine -notlike '*Get-CimInstance*' } | Measure-Object).Count");
  return {
    mainWindows: Number(mainWindows || 0),
    electronProcesses: Number(electronProcesses || 0),
    mouseHooks: Number(mouseHooks || 0)
  };
}

try {
  const result = {
    config: readConfigStatus(),
    runtime: readRuntimeStatus()
  };
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.config.jsonOk && result.runtime.mainWindows <= 1 ? 0 : 1);
} catch (error) {
  console.error(error?.stack || String(error));
  process.exit(1);
}
