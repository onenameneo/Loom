// Prevent @openuidev/react-lang from auto-mounting @openuidev/devtools in Electron
// development mode (which attempts to fetch a browser bundle from cdn.jsdelivr.net).
const OPENUI_DEVTOOLS_AUTO_MOUNT_FLAG = Symbol.for("openui.devtools.autoMount");
const globalScope = globalThis as Record<PropertyKey, unknown>;
if (!globalScope[OPENUI_DEVTOOLS_AUTO_MOUNT_FLAG]) {
  globalScope[OPENUI_DEVTOOLS_AUTO_MOUNT_FLAG] = true;
}

// Keep OpenUI lang-core runtime telemetry disabled even if an external environment sets opt-in flags.
if (typeof process !== "undefined" && process.env && !process.env.OPENUI_TELEMETRY_DISABLED) {
  process.env.OPENUI_TELEMETRY_DISABLED = "1";
}
