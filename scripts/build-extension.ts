import { cp, mkdir } from "fs/promises";
import { join } from "path";

const DIST = "dist/extension";

// Clean and create dist
await mkdir(DIST, { recursive: true });
await mkdir(join(DIST, "icons"), { recursive: true });

// Bundle background.ts (service worker)
const bgBuild = await Bun.build({
  entrypoints: ["extension/background.ts"],
  outdir: DIST,
  target: "browser",
  format: "esm",
  minify: false,
});

if (!bgBuild.success) {
  console.error("Background build failed:", bgBuild.logs);
  process.exit(1);
}

// Bundle popup.ts
const popupBuild = await Bun.build({
  entrypoints: ["extension/popup.ts"],
  outdir: DIST,
  target: "browser",
  format: "esm",
  minify: false,
});

if (!popupBuild.success) {
  console.error("Popup build failed:", popupBuild.logs);
  process.exit(1);
}

// Copy static files
await cp("extension/manifest.json", join(DIST, "manifest.json"));
await cp("extension/popup.html", join(DIST, "popup.html"));
await cp("extension/icons", join(DIST, "icons"), { recursive: true });

console.log(`Extension built to ${DIST}/`);
console.log("Load it in Chrome: chrome://extensions → Load unpacked → select dist/extension");
