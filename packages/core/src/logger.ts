import { AsyncLocalStorage } from "node:async_hooks";

// Module-scoped storage. Each async resource created while a `withLogContext`
// callback is executing inherits its store; two concurrent `withLogContext`
// calls with different tags produce entirely separate context chains, so
// interleaved requests never see each other's tag.
const als = new AsyncLocalStorage<{ tag: string }>();

export function withLogContext<T>(tag: string, fn: () => T): T {
  return als.run({ tag }, fn);
}

export function getLogTag(): string | undefined {
  return als.getStore()?.tag;
}

// Prepends `[tag] ` to the first argument when a tag is active. If the first
// argument isn't a string, the tag is prepended as a standalone argument so
// structured logs (objects, errors) aren't stringified in weird ways.
function prefix(args: unknown[]): unknown[] {
  const tag = getLogTag();
  if (!tag) return args;
  if (args.length === 0) return [`[${tag}]`];
  const [first, ...rest] = args;
  if (typeof first === "string") return [`[${tag}] ${first}`, ...rest];
  return [`[${tag}]`, first, ...rest];
}

export const log = {
  info(...args: unknown[]): void {
    console.log(...prefix(args));
  },
  warn(...args: unknown[]): void {
    console.warn(...prefix(args));
  },
  error(...args: unknown[]): void {
    console.error(...prefix(args));
  },
};
