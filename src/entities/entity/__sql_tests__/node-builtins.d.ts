// Minimal Node builtin declarations for SQL parity tests (tsconfig.sql-tests.json).
// Avoids pulling global @types/node timers into browser modules imported by parity tests.

declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function writeFileSync(path: string, data: string): void;
}

declare module "node:path" {
  const path: {
    join(...paths: string[]): string;
    resolve(...paths: string[]): string;
  };
  export default path;
}

declare module "node:url" {
  export function pathToFileURL(path: string): URL;
  export function fileURLToPath(url: string | URL): string;
}

declare const process: {
  cwd(): string;
  env: Record<string, string | undefined>;
  argv: string[];
  platform: string;
};
