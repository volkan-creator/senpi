// Throwaway measurement (never merged): latency of the bundled shell, and programs left after stop, timeout and quit.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { createPipeFallbackSession } from "../packages/pty/src/pipe-fallback.ts";

const win = process.platform === "win32";
const bash = win ? "node_modules/@code-yeongyu/senpi-shell-win32-" + process.arch + "/bash.exe" : "/bin/bash";
if (!existsSync(bash)) throw new Error("no shell at " + bash);
const program = (n) => (win ? "ping -n " + n + " 127.0.0.1" : "sleep " + n);
const within = (promise, ms) => {
	let timer;
	return Promise.race([promise, new Promise((r) => { timer = setTimeout(() => r("late"), ms); })]).finally(() => clearTimeout(timer));
};
function survivors(n) {
	if (!win) return spawnSync("pgrep", ["-xf", program(n)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).length;
	const r = spawnSync("tasklist.exe", ["/FI", "IMAGENAME eq PING.EXE", "/FO", "CSV", "/NH"], { encoding: "utf8" });
	if (r.status !== 0) throw new Error("could not list processes: " + r.stderr);
	return (r.stdout.match(/PING\.EXE/gi) ?? []).length;
}
// Only on the throwaway Windows machine: names are never killed on a shared host.
const clear = () => win && spawnSync("taskkill.exe", ["/F", "/T", "/IM", "PING.EXE"]);

/** Starts the shell and resolves once its background program is running. */
async function start(n, timeoutMs) {
	const s = createPipeFallbackSession({ command: bash, args: ["-c", program(n) + " & echo up; wait"], timeoutMs });
	await new Promise((resolve, reject) => {
		s.onData((d) => String(d).includes("up") && resolve());
		s.onExit((e) => reject(new Error("the shell ended early: " + JSON.stringify(e))));
	});
	return s;
}
/** The escalation a terminal stop uses: a normal kill, its lookup time, then a forced kill and one second. */
async function stop(s) {
	s.kill("SIGTERM");
	if ((await within(s.waitExit(), s.stopLookupMs ?? 5000)) !== "late") return s.programsUnaccounted(1000);
	s.kill("SIGKILL");
	await within(s.waitExit(), 1000);
	return s.programsUnaccounted(1000);
}

if (process.argv[2] === "quit-child") {
	const s = await start(process.argv[3]);
	s.kill("SIGTERM");
	await within(s.waitExit(), 2000); // the time a quit gives all shutdown handlers
	process.exit(0);
}

const out = { platform: process.platform + "-" + process.arch, commit: process.env.PROOF_COMMIT, cases: [] };
const measure = async (name, n, run) => {
	const at = performance.now();
	const report = await run(n);
	const ms = Math.round(performance.now() - at);
	await new Promise((r) => setTimeout(r, 1000)); // an ended process may stay listed for a moment
	out.cases.push({ name, ms, survivors: survivors(n), report });
	clear();
};
const once = async () => {
	const at = performance.now();
	const s = createPipeFallbackSession({ command: bash, args: ["-c", "echo hi"] });
	await new Promise((resolve) => s.onData(resolve));
	const ms = Math.round(performance.now() - at);
	await s.waitExit();
	exits.push(Math.round(performance.now() - at));
	const path = s.windowsJobOwnership;
	paths.add(path === undefined ? "none" : path.reason ? path.kind + " (" + path.reason + ")" : path.kind);
	return ms;
};
const exits = [], paths = new Set();
out.firstOutputMs = await once();
out.firstExitMs = exits.pop();
await measure("stop-right-after-start", 301, async (n) => stop(await start(n)));
await measure("timeout-2s", 302, async (n) => { const s = await start(n, 2000); const e = await within(s.waitExit(), 20000); return e === "late" ? "no exit in 20 s" : await s.programsUnaccounted(1000); });
await measure("quit-right-after-start", 303, async (n) => {
	const c = spawn(process.execPath, [process.argv[1], "quit-child", String(n)], { stdio: "inherit" });
	const [code] = await new Promise((r) => c.once("exit", (...a) => r(a)));
	if (code !== 0) throw new Error("quit child exit " + code);
});
// The program starts only after the stop began, so a process listing taken by the stop cannot contain it.
await measure("stop-before-program-starts", 304, async (n) => {
	const s = createPipeFallbackSession({ command: bash, args: ["-c", "(sleep 0.3; exec " + program(n) + ") & echo up; wait"] });
	await new Promise((resolve) => s.onData((d) => String(d).includes("up") && resolve()));
	return stop(s);
});
// The machine is busy, as when many programs start at once: every lookup the stop needs gets slower.
await measure("stop-on-a-busy-machine", 305, async (n) => {
	const busy = Array.from({ length: availableParallelism() * 2 }, () => spawn(process.execPath, ["-e", "for(;;);"], { stdio: "ignore" }));
	try { return await stop(await start(n)); } finally { for (const b of busy) b.kill("SIGKILL"); }
});
out.repeatOutputMs = [];
for (let i = 0; i < 10; i++) out.repeatOutputMs.push(await once());
out.repeatExitMs = exits;
// A server the command leaves running must survive its shell and still be ended by a later kill.
{
	const s = createPipeFallbackSession({ command: bash, args: ["-c", program(306) + " >/dev/null 2>&1 & echo up"] });
	const at = performance.now();
	await within(s.waitExit(), 20000);
	const settledMs = Math.round(performance.now() - at);
	await new Promise((r) => setTimeout(r, 1000));
	const running = survivors(306);
	s.kill("SIGTERM");
	await new Promise((r) => setTimeout(r, 1500));
	out.leftover = { settledMs, running, afterKill: survivors(306) };
	clear();
}
out.ownership = [...paths];
console.log("PROOF " + JSON.stringify(out));
writeFileSync("proof.json", JSON.stringify(out));
if (process.env.PROOF_REQUIRE_CLEAN === "true") {
	const bad = out.cases.filter((c) => c.survivors > 0).map((c) => c.name);
	if (win && out.ownership.join() !== "job") bad.push("not owned by a job: " + out.ownership);
	if (out.leftover.running !== 1 || out.leftover.afterKill !== 0) bad.push("leftover " + JSON.stringify(out.leftover));
	if (bad.length > 0) { console.error("failed: " + bad.join("; ")); process.exit(1); }
}
