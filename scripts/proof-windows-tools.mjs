// Throwaway, never merged: checks on a real Windows machine what the tests only simulate. Run with Bun after npm ci.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, utimesSync, writeSync, closeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
const out = { platform: process.platform + "-" + process.arch, commit: process.env.PROOF_COMMIT };
const problems = [];
const check = (name, ok, detail) => { out[name] = { ok, detail }; if (!ok) problems.push(name); };
const timed = async (run) => { const at = performance.now(); const value = await run(); return { value, ms: Math.round(performance.now() - at) }; };

// SB13: the lists read through [wmisearcher], by full path, with PowerShell's folder missing from PATH.
const tree = await import(resolve("packages/agent/src/harness/env/windows-process-tree.ts"));
if (tree.listWindowsProcesses) {
	const path = process.env.PATH;
	process.env.PATH = dirname(process.execPath);
	const startedAt = Date.now();
	const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
	await new Promise((r) => child.once("spawn", r));
	try {
		const { value: rows, ms } = await timed(() => tree.listWindowsProcessRowsSync(60_000));
		const row = rows?.find(({ pid }) => pid === child.pid);
		// FILETIME counts 100 ns steps since 1601; a wrong time zone would be off by hours.
		const created = row && Number(row.createdAt / 10_000n) - 11_644_473_600_000;
		check("processList", row?.parentPid === process.pid && Math.abs(created - startedAt) < 60_000, { ms, rows: rows?.length, offByMs: created && created - startedAt });
		const { CHROME_PROCESS_QUERY } = await import(resolve("packages/coding-agent/src/core/webview/windows-chrome-tree.ts"));
		const chrome = await timed(() => tree.listWindowsProcesses(CHROME_PROCESS_QUERY, 60_000));
		check("chromeList", chrome.value.some(({ pid }) => pid === child.pid), { ms: chrome.ms, rows: chrome.value.length });
	} catch (error) { check("processList", false, String(error)); }
	finally { child.kill(); process.env.PATH = path; }
}

// SB12, SB4, SB16: the shell's content check, and what a user reads when a file is gone.
const shell = await import(resolve("packages/coding-agent/src/utils/bundled-shell.ts"));
const { noBashShellMessage } = await import(resolve("packages/agent/src/harness/env/windows-bash.ts"));
const found = shell.locateBundledWindowsShell();
check("shellFound", found.kind === "found", found);
if (found.kind === "found") {
	const dir = dirname(found.bash), record = join(dir, ".senpi-verified"), timeout = join(dir, "tools", "timeout.exe"), saved = join(dir, "..", "proof-saved.exe");
	if (shell.createDamageCheck) {
		const fresh = () => shell.createDamageCheck();
		const { createRequire } = await import("node:module");
		const files = createRequire(import.meta.url)(resolve("native/shell/pin.json")).published.artifacts[out.platform].files;
		rmSync(record, { force: true });
		const first = await timed(() => fresh()(dir, files));
		const later = await timed(() => fresh()(dir, files));
		check("hash", first.value === undefined && later.value === undefined && existsSync(record), { firstMs: first.ms, laterMs: later.ms });
		copyFileSync(timeout, saved);
		const { size, atime, mtime } = statSync(timeout), fd = openSync(timeout, "r+"), byte = Buffer.alloc(1);
		readSync(fd, byte, 0, 1, size - 1); byte[0] ^= 1; writeSync(fd, byte, 0, 1, size - 1); closeSync(fd); utimesSync(timeout, atime, mtime);
		const damaged = shell.locateBundledWindowsShell();
		check("sameSizeDamage", damaged.kind === "invalid" && /timeout\.exe/.test(damaged.reason), damaged);
		rmSync(timeout); renameSync(saved, timeout);
	}
	renameSync(found.bash, found.bash + ".gone");
	const gone = shell.locateBundledWindowsShell();
	const message = noBashShellMessage({ gitBashSearched: [], bundled: gone });
	renameSync(found.bash + ".gone", found.bash);
	check("missingFileIsNamed", gone.kind !== "found" && /bash\.exe/.test(message), message);
	const back = shell.locateBundledWindowsShell();
	check("usableAgainInTheSameProcess", back.kind === "found", back);
}
console.log("TOOLS " + JSON.stringify(out));
if (problems.length > 0) { console.error("failed: " + problems.join(", ")); process.exit(1); }
