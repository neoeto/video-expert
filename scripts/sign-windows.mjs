#!/usr/bin/env node
/**
 * Custom Tauri v2 Windows `signCommand` wrapper for fixed self-signed PKCS#12 (.pfx/.p12)
 * code signing via Windows SDK `signtool.exe`.
 *
 * Reads credentials strictly from environment variables so passwords never appear in
 * config files or command-line logs:
 *   - WINDOWS_PFX_PATH       : Path to the decoded `.pfx` / `.p12` file
 *   - SIGNING_CERT_PASSWORD  : Export password for the `.pfx` / `.p12` file
 *   - SIGNTOOL_PATH          : Optional explicit path to `signtool.exe`
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const targetFile = process.argv[2];
if (!targetFile) {
  console.error("Usage: node scripts/sign-windows.mjs <file-to-sign>");
  process.exit(1);
}

const pfxPath = process.env.WINDOWS_PFX_PATH ? path.resolve(process.env.WINDOWS_PFX_PATH) : "";
const pfxPassword = process.env.SIGNING_CERT_PASSWORD;

if (!pfxPath || !fs.existsSync(pfxPath)) {
  console.error(`Error: WINDOWS_PFX_PATH not found: ${pfxPath || "(unset)"}`);
  process.exit(1);
}
if (!pfxPassword) {
  console.error("Error: SIGNING_CERT_PASSWORD environment variable is not set.");
  process.exit(1);
}

function findSignTool() {
  if (process.env.SIGNTOOL_PATH && fs.existsSync(process.env.SIGNTOOL_PATH)) {
    return process.env.SIGNTOOL_PATH;
  }

  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const kitsBinRoot = path.join(programFilesX86, "Windows Kits", "10", "bin");
  if (fs.existsSync(kitsBinRoot)) {
    const versions = fs
      .readdirSync(kitsBinRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d+\./.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

    for (const ver of versions) {
      for (const arch of ["x64", "x86"]) {
        const candidate = path.join(kitsBinRoot, ver, arch, "signtool.exe");
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  return "signtool.exe";
}

const signtool = findSignTool();
const tsaServers = [
  "http://timestamp.digicert.com",
  "http://timestamp.sectigo.com",
];

function runSignTool(tsaUrl) {
  const args = [
    "sign",
    "/f",
    pfxPath,
    "/p",
    pfxPassword,
    "/fd",
    "sha256",
  ];
  if (tsaUrl) {
    args.push("/tr", tsaUrl, "/td", "sha256");
  }
  args.push(targetFile);

  execFileSync(signtool, args, { stdio: "inherit" });
}

let signed = false;
for (const tsa of tsaServers) {
  try {
    console.log(`🔏 Signing ${path.basename(targetFile)} (TSA: ${tsa})...`);
    runSignTool(tsa);
    signed = true;
    break;
  } catch (err) {
    console.warn(`⚠️ signtool with TSA ${tsa} failed: ${err.message}`);
  }
}

if (!signed) {
  console.warn(`⚠️ Timestamp servers unavailable; signing ${path.basename(targetFile)} without timestamp...`);
  runSignTool(null);
}

console.log(`✅ Signed: ${targetFile}`);
