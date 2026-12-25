#!/usr/bin/env node
/**
 * Verifies that the packaged macOS VideoExpert.app has ZERO external dynamic library
 * dependencies (no /opt/homebrew or /usr/local links) and that bundled ffmpeg/ffprobe
 * execute cleanly in a stripped environment (`env -i PATH=/usr/bin:/bin`).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function findAppBundle() {
  if (process.env.VE_APP_BUNDLE_PATH) {
    const explicit = path.resolve(ROOT, process.env.VE_APP_BUNDLE_PATH);
    if (fs.existsSync(explicit)) return explicit;
    throw new Error(`VE_APP_BUNDLE_PATH not found: ${explicit}`);
  }
  const candidates = [
    path.join(ROOT, "target/release/bundle/macos/VideoExpert.app"),
    path.join(ROOT, "apps/desktop/src-tauri/target/release/bundle/macos/VideoExpert.app"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`VideoExpert.app not found in:\n  ${candidates.join("\n  ")}`);
}

function listDeps(machoPath) {
  const out = execFileSync("otool", ["-L", machoPath], { encoding: "utf8" });
  return out
    .split("\n")
    .slice(1)
    .map((line) => line.match(/^\s+(.+?)\s+\(compatibility version/)?.[1]?.trim())
    .filter(Boolean);
}

function isAllowedDep(dep) {
  return (
    dep.startsWith("/System/Library/") ||
    dep.startsWith("/usr/lib/") ||
    dep.startsWith("@rpath/") ||
    dep.startsWith("@loader_path/") ||
    dep.startsWith("@executable_path/")
  );
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSizeBytes(p);
    } else if (entry.isFile()) {
      total += fs.statSync(p).size;
    }
  }
  return total;
}

if (process.platform !== "darwin") {
  console.log("verify-bundle: macOS Mach-O check skipped on non-macOS host.");
  process.exit(0);
}

const appPath = findAppBundle();
const macosDir = path.join(appPath, "Contents/MacOS");
const frameworksDir = path.join(appPath, "Contents/Frameworks");

console.log(`🔍 Inspecting bundle: ${appPath}`);

const filesToScan = [];
for (const f of fs.readdirSync(macosDir)) {
  const p = path.join(macosDir, f);
  if (fs.statSync(p).isFile()) filesToScan.push(p);
}
if (fs.existsSync(frameworksDir)) {
  for (const f of fs.readdirSync(frameworksDir)) {
    if (f.endsWith(".dylib")) filesToScan.push(path.join(frameworksDir, f));
  }
}

let violations = 0;
for (const file of filesToScan) {
  const deps = listDeps(file);
  for (const dep of deps) {
    if (!isAllowedDep(dep)) {
      console.error(`❌ External dependency leaked in ${path.relative(appPath, file)}: ${dep}`);
      violations++;
    }
  }
}

if (violations > 0) {
  console.error(`\nFAILED: Found ${violations} leaked external dynamic library reference(s).`);
  process.exit(1);
}
console.log(`✅ Mach-O audit passed: 0 external dependencies across ${filesToScan.length} binaries/dylibs.`);

// Verify bundled ffmpeg and ffprobe execute in a completely stripped environment (no Homebrew PATH)
const cleanEnv = { PATH: "/usr/bin:/bin" };
const bundledFfmpeg = path.join(macosDir, "ffmpeg");
const bundledFfprobe = path.join(macosDir, "ffprobe");

const ffmpegVer = execFileSync(bundledFfmpeg, ["-version"], {
  encoding: "utf8",
  env: cleanEnv,
}).split("\n")[0];
const ffprobeVer = execFileSync(bundledFfprobe, ["-version"], {
  encoding: "utf8",
  env: cleanEnv,
}).split("\n")[0];

console.log(`✅ Isolated env -i execution passed:`);
console.log(`   - ${ffmpegVer}`);
console.log(`   - ${ffprobeVer}`);

const appSizeMb = (dirSizeBytes(appPath) / 1024 / 1024).toFixed(2);
const fwSizeMb = fs.existsSync(frameworksDir)
  ? (dirSizeBytes(frameworksDir) / 1024 / 1024).toFixed(2)
  : "0.00";
console.log(`📦 Bundle metrics: VideoExpert.app = ${appSizeMb} MB (Frameworks = ${fwSizeMb} MB)`);

const dmgDir = path.join(path.dirname(appPath), "../dmg");
if (fs.existsSync(dmgDir)) {
  for (const f of fs.readdirSync(dmgDir)) {
    if (f.endsWith(".dmg")) {
      const mb = (fs.statSync(path.join(dmgDir, f)).size / 1024 / 1024).toFixed(2);
      console.log(`💿 Installer DMG: ${f} = ${mb} MB`);
    }
  }
}
