// The parts of Node.js used here, because @types/node is not a dependency.

declare module "node:child_process" {
  interface ChildProcess {
    readonly exitCode: number | null;
    readonly signalCode: string | null;
    kill(signal?: "SIGTERM" | "SIGKILL"): boolean;
    once(event: "exit" | "error", listener: () => void): this;
  }
  export function spawn(
    command: string,
    args: string[],
    options: { env: Record<string, string>; stdio: ["ignore", "ignore", number] },
  ): ChildProcess;
  export function execFileSync(
    command: string,
    args: string[],
    options: { cwd: string; encoding: "utf8" },
  ): string;
}

declare module "node:fs" {
  export function copyFileSync(from: string, to: string): void;
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string): void;
  export function mkdtempSync(prefix: string): string;
  export function openSync(path: string, flags: "w"): number;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function rmSync(path: string, options: { recursive: true; force: true }): void;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  exitCode: number | undefined;
  version: string;
  exit(code: number): never;
  on(event: "exit" | "SIGINT" | "SIGTERM", listener: () => void): void;
};

interface ImportMeta {
  readonly dirname: string;
}
