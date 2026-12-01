const fs = require("node:fs");
const path = require("node:path");
const runtime = process.argv[2] || "<LOCAL_HOME>/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules";
const { icons } = require(path.join(runtime, "lucide"));
const sharp = require(path.join(runtime, "sharp"));
const names = { activity: "Activity", bluetooth: "Bluetooth", history: "History", stethoscope: "Stethoscope", sliders: "SlidersHorizontal",
  chevron: "ChevronRight", play: "Play", pause: "Pause", square: "Square", search: "Search", unplug: "Unplug", crosshair: "Crosshair",
  download: "Download", upload: "Upload", list: "ListChecks", compare: "ArrowLeftRight", share: "Share2", back: "ChevronLeft", send: "Send",
  save: "Save", x: "X", refresh: "RefreshCw", trash: "Trash2", battery: "Battery", rotate: "RotateCw", chart: "ChartNoAxesCombined", clock: "Clock", power: "Power" };

async function main() {
  const output = path.resolve(__dirname, "../miniprogram/assets/icons");
  fs.mkdirSync(output, { recursive: true });
  for (const [name, symbol] of Object.entries(names)) {
    if (!icons[symbol]) throw new Error(`Missing Lucide icon ${symbol}`);
    const shapes = icons[symbol].map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([key, value]) => `${key}="${value}"`).join(" ")}/>`).join("");
    for (const [suffix, color] of [["", "#65717e"], ["-active", "#087cff"]]) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`;
      await sharp(Buffer.from(svg)).png().toFile(path.join(output, `${name}${suffix}.png`));
    }
  }
  fs.copyFileSync(path.join(runtime, "lucide/LICENSE"), path.join(output, "LUCIDE-LICENSE"));
  console.log(`Generated ${Object.keys(names).length * 2} Lucide PNG assets`);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
