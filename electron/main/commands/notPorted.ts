import type { BrowserEngine } from "../engine/BrowserEngine";

const NOT_PORTED: readonly (readonly [command: string, emptyAnswer: unknown])[] = [];

export function registerNotPortedCommands(engine: BrowserEngine): string[] {
  for (const [command, emptyAnswer] of NOT_PORTED) {
    if (engine.commands.has(command)) continue;
    engine.commands.register(command, {
      allow: ["chrome", "overlay", "internal"],
      validate: () => undefined,
      handler: () => emptyAnswer,
    });
  }
  return NOT_PORTED.map(([command]) => command);
}
