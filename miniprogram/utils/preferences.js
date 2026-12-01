const KEY = "spm.preferences.v1";
const DEFAULTS = { theme: "system", reduceMotion: false, haptics: true, reconnect: true, powerWindow: 3 };

function normalizePreferences(value = {}) {
  return {
    theme: ["system", "light", "dark"].includes(value.theme) ? value.theme : DEFAULTS.theme,
    reduceMotion: typeof value.reduceMotion === "boolean" ? value.reduceMotion : false,
    haptics: typeof value.haptics === "boolean" ? value.haptics : true,
    reconnect: typeof value.reconnect === "boolean" ? value.reconnect : true,
    powerWindow: [0, 3, 10].includes(value.powerWindow) ? value.powerWindow : 3
  };
}

function loadPreferences(storage) {
  try { return normalizePreferences(storage.getStorageSync(KEY)); }
  catch (_) { return { ...DEFAULTS }; }
}

function savePreferences(storage, value) { storage.setStorageSync(KEY, normalizePreferences(value)); }
module.exports = { DEFAULTS, normalizePreferences, loadPreferences, savePreferences };
