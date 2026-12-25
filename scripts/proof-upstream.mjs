// Throwaway: what the standalone shell answers for nohup, setsid and a script operand on PATH.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const bash = resolve("node_modules/@code-yeongyu/senpi-shell-win32-" + process.arch + "/bash.exe");
for (const d of ["C:\\shtools", "C:\\elsewhere"]) mkdirSync(d, { recursive: true });
writeFileSync("C:\\shtools\\hello.sh", "echo found\n");
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|pi_disable_.*)$/i.test(k)));
const run = (name, args, path, key = "PATH") => {
	const r = spawnSync(bash, args, { cwd: "C:\\elsewhere", env: { ...base, [key]: path }, encoding: "utf8", timeout: 20000 });
	console.log("UPSTREAM " + JSON.stringify({ name, arch: process.arch, status: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error?.message }));
};
const sys = "C:\\Windows\\System32";
run("nohup", ["-c", "nohup true"], sys);
run("setsid", ["-c", "setsid true"], sys);
run("operand, first of two entries", ["hello.sh"], "C:\\shtools;" + sys);
run("operand, variable named Path", ["hello.sh"], "C:\\shtools;" + sys, "Path");
run("control: source finds it", ["-c", "source hello.sh"], "C:\\shtools;" + sys);
run("control: full path", ["C:/shtools/hello.sh"], sys);
