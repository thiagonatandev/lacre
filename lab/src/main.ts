import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { type Attack, attacks, NOT_RUN } from "./attacks.ts";
import { captureNormally } from "./browser.ts";
import { formatAnswers, makeReport, type Result } from "./report.ts";
import { ROOT, SERVER_LOG, startServer, testDatabaseUrl } from "./server.ts";

const REPORT = "docs/lab.md";

function output(command: string, args: string[], cwd = ROOT): string {
  return execFileSync(command, args, { cwd, encoding: "utf8" }).trim();
}

function currentCommit(): string {
  const changes = output("git", ["status", "--porcelain", "--", ".", `:!${REPORT}`]);
  const commit = output("git", ["rev-parse", "HEAD"]);
  return changes === "" ? commit : `${commit}, com alterações locais ainda não commitadas`;
}

/** Never rejects: an attack that breaks is a result that was not expected. */
async function run(attack: Attack, workDir: string): Promise<{ result: Result; matches: boolean }> {
  let result: Result;
  try {
    result = { attack, ...(await attack.run(workDir)) };
  } catch (error) {
    result = { attack, answers: { error: String(error) } };
  }
  const variants = new Set([...Object.keys(attack.expected), ...Object.keys(result.answers)]);
  const matches = [...variants].every((key) => attack.expected[key] === result.answers[key]);
  const obtained = formatAnswers(result.answers);
  console.log(
    matches
      ? `${attack.id}: ${attack.situation} (${obtained})`
      : `${attack.id}: UNEXPECTED\n  expected ${formatAnswers(attack.expected)}\n  obtained ${obtained}`,
  );
  return { result, matches };
}

async function main(workDir: string): Promise<void> {
  if (process.argv.length > 2) throw new Error("the lab takes no arguments");
  const stopServer = await startServer(testDatabaseUrl(), workDir);
  try {
    const legitimate = await captureNormally();
    if (legitimate.answer !== "200 valid") {
      throw new Error(`the legitimate capture was answered with ${legitimate.answer}`);
    }
    console.log(`Legitimate capture: ${legitimate.answer}`);

    const waiting = attacks.filter((attack) => attack.background).map((attack) => run(attack, workDir));
    const finished = [];
    for (const attack of attacks.filter((attack) => !attack.background)) {
      finished.push(await run(attack, workDir));
    }
    console.log(`${NOT_RUN.id}: não executado`);
    console.log("Waiting for a session to expire...");
    finished.push(...(await Promise.all(waiting)));

    const unexpected = finished.filter(({ matches }) => !matches).length;
    if (unexpected > 0) {
      throw new Error(`${unexpected} attack(s) with an unexpected result; ${REPORT} was not updated`);
    }
    const versions = {
      commit: currentCommit(),
      go: output("go", ["env", "GOVERSION"], `${ROOT}/server`).replace("go", ""),
      node: process.version.slice(1),
      chromium: legitimate.version,
    };
    const results = finished.map(({ result }) => result);
    writeFileSync(`${ROOT}/${REPORT}`, makeReport(results, versions, new Date()));
    console.log(`Every result was as expected. Report written to ${REPORT}`);
  } finally {
    await stopServer();
  }
}

const workDir = mkdtempSync(`${tmpdir()}/lacre-lab-`);
process.on("exit", () => rmSync(workDir, { recursive: true, force: true }));
// process.exit() runs the "exit" listeners, which also kill the server.
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
try {
  await main(workDir);
} catch (error) {
  const log = `${workDir}/${SERVER_LOG}`;
  if (existsSync(log)) console.error(`Server log:\n${readFileSync(log, "utf8")}`);
  console.error(`Lab failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
