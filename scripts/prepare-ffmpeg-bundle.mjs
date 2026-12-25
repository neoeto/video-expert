#!/usr/bin/env node
/**
 * Prepares a self-contained, zero-external-dependency FFmpeg bundle for VideoExpert.
 *
 * macOS:
 *  - Discovers Homebrew FFmpeg binaries (`ffmpeg`, `ffprobe`) and recursively collects all
 *    non-system Mach-O `.dylib` dependencies via `otool -L`.
 *  - Copies binaries to `apps/desktop/src-tauri/binaries/{ffmpeg,ffprobe}-<target-triple>`.
 *  - Copies libraries to `apps/desktop/src-tauri/vendor/ffmpeg/lib/` (plus unversioned link symlinks).
 *  - Rewrites all Mach-O install names & references to `@rpath/...` and `@loader_path/...`,
 *    and ad-hoc signs every modified Mach-O binary/library (required on Apple Silicon).
 *  - Generates `apps/desktop/src-tauri/tauri.ffmpeg.conf.json` for `tauri build --config`.
 *
 * Windows:
 *  - Reads `FFMPEG_SHARED_DIR` (pointing to a shared FFmpeg build containing `bin/ffmpeg.exe`,
 *    `bin/ffprobe.exe`, `bin/*.dll`, `lib/*.lib`, `include/`) and stages them for Tauri bundling.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TAURI_DIR = path.join(ROOT, "apps/desktop/src-tauri");
const BINARIES_DIR = path.join(TAURI_DIR, "binaries");
const VENDOR_DIR = path.join(TAURI_DIR, "vendor/ffmpeg");
const VENDOR_LIB_DIR = path.join(VENDOR_DIR, "lib");
const VENDOR_INC_DIR = path.join(VENDOR_DIR, "include");
const TAURI_FFMPEG_CONF = path.join(TAURI_DIR, "tauri.ffmpeg.conf.json");

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();
}

function getTargetTriple() {
  try {
    const out = run("rustc", ["-vV"]);
    const m = out.match(/^host:\s+(.+)$/m);
    if (m) return m[1].trim();
  } catch {
    // fallback below
  }
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (process.platform === "win32") {
    return process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  return "x86_64-unknown-linux-gnu";
}

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function isMacSystemLib(depPath) {
  return (
    depPath.startsWith("/System/Library/") ||
    depPath.startsWith("/usr/lib/") ||
    depPath.startsWith("@rpath/") ||
    depPath.startsWith("@loader_path/") ||
    depPath.startsWith("@executable_path/")
  );
}

function parseOtoolDeps(machoPath) {
  const out = run("otool", ["-L", machoPath]);
  const lines = out.split("\n").slice(1); // skip header line
  const deps = [];
  for (const line of lines) {
    const m = line.match(/^\s+(.+?)\s+\(compatibility version/);
    if (m) deps.push(m[1].trim());
  }
  return deps;
}

function resolveMacDep(depPath, parentRealPath) {
  if (fs.existsSync(depPath)) return depPath;
  if (depPath.startsWith("@loader_path/")) {
    const rel = depPath.slice("@loader_path/".length);
    const cand = path.resolve(path.dirname(parentRealPath), rel);
    if (fs.existsSync(cand)) return cand;
  }
  if (depPath.startsWith("@rpath/")) {
    const base = path.basename(depPath);
    for (const dir of ["/opt/homebrew/lib", "/usr/local/lib"]) {
      const cand = path.join(dir, base);
      if (fs.existsSync(cand)) return cand;
    }
  }
  return depPath;
}

function prepareMacOS(triple) {
  const ffmpegPrefix = (() => {
    for (const p of ["/opt/homebrew/opt/ffmpeg", "/usr/local/opt/ffmpeg"]) {
      if (fs.existsSync(path.join(p, "bin/ffmpeg"))) return p;
    }
    throw new Error("Homebrew FFmpeg not found. Run `brew install ffmpeg pkg-config` first.");
  })();

  const srcFfmpeg = path.join(ffmpegPrefix, "bin/ffmpeg");
  const srcFfprobe = path.join(ffmpegPrefix, "bin/ffprobe");
  const srcInclude = path.join(ffmpegPrefix, "include");

  cleanDir(BINARIES_DIR);
  cleanDir(VENDOR_LIB_DIR);
  cleanDir(VENDOR_INC_DIR);

  // Copy headers so `ve-media/build.rs` can compile ve_ffmpeg_shim.c without pkg-config
  fs.cpSync(srcInclude, VENDOR_INC_DIR, { recursive: true });

  // Copy ffmpeg & ffprobe binaries as Tauri sidecars
  const dstFfmpeg = path.join(BINARIES_DIR, `ffmpeg-${triple}`);
  const dstFfprobe = path.join(BINARIES_DIR, `ffprobe-${triple}`);
  fs.copyFileSync(srcFfmpeg, dstFfmpeg);
  fs.copyFileSync(srcFfprobe, dstFfprobe);
  fs.chmodSync(dstFfmpeg, 0o755);
  fs.chmodSync(dstFfprobe, 0o755);

  // Recursively discover all non-system dylibs referenced by ffmpeg, ffprobe, and their deps
  // Map: installNameBasename (e.g. libavcodec.63.dylib) -> real source file path
  const dylibMap = new Map();
  const visitedRealPaths = new Set();
  const queue = [
    { src: fs.realpathSync(srcFfmpeg), isMainBin: true },
    { src: fs.realpathSync(srcFfprobe), isMainBin: true },
  ];

  // Also seed core libav* libraries directly linked by ve-media
  for (const libName of [
    "libavformat.dylib",
    "libavcodec.dylib",
    "libavutil.dylib",
    "libswscale.dylib",
    "libswresample.dylib",
  ]) {
    const p = path.join(ffmpegPrefix, "lib", libName);
    if (fs.existsSync(p)) {
      const real = fs.realpathSync(p);
      // Use the install-name basename (e.g. libavcodec.63.dylib)
      const id = run("otool", ["-D", real]).split("\n")[1]?.trim();
      const base = id ? path.basename(id) : path.basename(real);
      dylibMap.set(base, real);
      queue.push({ src: real, isMainBin: false });
    }
  }

  while (queue.length > 0) {
    const item = queue.shift();
    if (visitedRealPaths.has(item.src)) continue;
    visitedRealPaths.add(item.src);

    const deps = parseOtoolDeps(item.src);
    for (const rawDep of deps) {
      if (isMacSystemLib(rawDep)) continue;
      const resolved = resolveMacDep(rawDep, item.src);
      if (!fs.existsSync(resolved)) {
        throw new Error(`Could not resolve dylib dependency: ${rawDep} (from ${item.src})`);
      }
      const real = fs.realpathSync(resolved);
      const base = path.basename(rawDep);
      if (!dylibMap.has(base)) {
        dylibMap.set(base, real);
      }
      if (!visitedRealPaths.has(real)) {
        queue.push({ src: real, isMainBin: false });
      }
    }
  }

  // Copy all discovered dylibs into vendor/ffmpeg/lib/
  const stagedDylibs = [];
  for (const [baseName, realSrc] of dylibMap.entries()) {
    const dst = path.join(VENDOR_LIB_DIR, baseName);
    fs.copyFileSync(realSrc, dst);
    fs.chmodSync(dst, 0o755);
    stagedDylibs.push({ baseName, dst });
  }

  // Create link-time unversioned symlinks (libavcodec.dylib -> libavcodec.63.dylib)
  // These are used by `ld` during cargo build and NOT listed in tauri.ffmpeg.conf.json
  for (const shortName of ["libavformat", "libavcodec", "libavutil", "libswscale", "libswresample"]) {
    const match = stagedDylibs.find(
      (d) => d.baseName.startsWith(`${shortName}.`) && d.baseName.endsWith(".dylib")
    );
    if (match) {
      const linkPath = path.join(VENDOR_LIB_DIR, `${shortName}.dylib`);
      if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath);
      fs.symlinkSync(match.baseName, linkPath);
    }
  }

  // Rewrite Mach-O install names & references for every staged dylib
  for (const { baseName, dst } of stagedDylibs) {
    run("install_name_tool", ["-id", `@rpath/${baseName}`, dst]);
    const deps = parseOtoolDeps(dst);
    for (const rawDep of deps) {
      if (isMacSystemLib(rawDep)) continue;
      const depBase = path.basename(rawDep);
      if (depBase === baseName) continue;
      run("install_name_tool", ["-change", rawDep, `@loader_path/${depBase}`, dst]);
    }
  }

  // Rewrite references inside ffmpeg & ffprobe binaries to `@loader_path/../Frameworks/<lib>`
  for (const binPath of [dstFfmpeg, dstFfprobe]) {
    const deps = parseOtoolDeps(binPath);
    for (const rawDep of deps) {
      if (isMacSystemLib(rawDep)) continue;
      const depBase = path.basename(rawDep);
      run("install_name_tool", [
        "-change",
        rawDep,
        `@loader_path/../Frameworks/${depBase}`,
        binPath,
      ]);
    }
  }

  // Re-sign all modified Mach-O binaries & dylibs (required on Apple Silicon)
  for (const { dst } of stagedDylibs) {
    run("codesign", ["--force", "--sign", "-", dst]);
  }
  run("codesign", ["--force", "--sign", "-", dstFfmpeg]);
  run("codesign", ["--force", "--sign", "-", dstFfprobe]);

  // Write Tauri config overlay for zero-dependency bundling
  const frameworks = stagedDylibs
    .map((d) => `vendor/ffmpeg/lib/${d.baseName}`)
    .sort();

  const overlay = {
    bundle: {
      externalBin: ["binaries/ffmpeg", "binaries/ffprobe"],
      macOS: {
        frameworks,
      },
    },
  };
  fs.writeFileSync(TAURI_FFMPEG_CONF, JSON.stringify(overlay, null, 2) + "\n");

  // Compute total size
  let totalBytes = fs.statSync(dstFfmpeg).size + fs.statSync(dstFfprobe).size;
  for (const { dst } of stagedDylibs) {
    totalBytes += fs.statSync(dst).size;
  }

  console.log(`✅ Prepared macOS self-contained FFmpeg bundle (${triple}):`);
  console.log(`   - Sidecars: binaries/ffmpeg-${triple}, binaries/ffprobe-${triple}`);
  console.log(`   - Relocated frameworks: ${stagedDylibs.length} dylibs in vendor/ffmpeg/lib/`);
  console.log(`   - Total uncompressed FFmpeg payload: ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
  console.log(`   - Generated Tauri config overlay: ${path.relative(ROOT, TAURI_FFMPEG_CONF)}`);
}

function prepareWindows(triple) {
  const sharedDir = process.env.FFMPEG_SHARED_DIR;
  if (!sharedDir || !fs.existsSync(sharedDir)) {
    throw new Error(
      "On Windows, set FFMPEG_SHARED_DIR to an FFmpeg shared build folder containing bin/, lib/, include/."
    );
  }
  cleanDir(BINARIES_DIR);
  cleanDir(VENDOR_LIB_DIR);
  cleanDir(VENDOR_INC_DIR);

  const binDir = path.join(sharedDir, "bin");
  const libDir = path.join(sharedDir, "lib");
  const incDir = path.join(sharedDir, "include");

  fs.cpSync(incDir, VENDOR_INC_DIR, { recursive: true });
  for (const f of fs.readdirSync(libDir)) {
    if (f.endsWith(".lib")) {
      fs.copyFileSync(path.join(libDir, f), path.join(VENDOR_LIB_DIR, f));
    }
  }

  fs.copyFileSync(
    path.join(binDir, "ffmpeg.exe"),
    path.join(BINARIES_DIR, `ffmpeg-${triple}.exe`)
  );
  fs.copyFileSync(
    path.join(binDir, "ffprobe.exe"),
    path.join(BINARIES_DIR, `ffprobe-${triple}.exe`)
  );

  const resources = {};
  for (const f of fs.readdirSync(binDir)) {
    if (f.toLowerCase().endsWith(".dll")) {
      fs.copyFileSync(path.join(binDir, f), path.join(VENDOR_LIB_DIR, f));
      resources[`vendor/ffmpeg/lib/${f}`] = f;
    }
  }

  const overlay = {
    bundle: {
      externalBin: ["binaries/ffmpeg", "binaries/ffprobe"],
      resources,
    },
  };
  fs.writeFileSync(TAURI_FFMPEG_CONF, JSON.stringify(overlay, null, 2) + "\n");
  console.log(`✅ Prepared Windows self-contained FFmpeg bundle (${triple})`);
}

const triple = getTargetTriple();
if (process.platform === "darwin") {
  prepareMacOS(triple);
} else if (process.platform === "win32") {
  prepareWindows(triple);
} else {
  throw new Error(`Unsupported platform for prepare-ffmpeg-bundle: ${process.platform}`);
}
