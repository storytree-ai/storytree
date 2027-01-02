import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { SignInState } from "./bridge.js";

export type { SignInState };

export interface LoginItem {
  openAtLogin: boolean;
  args: string[];
  name: string;
}

export const SIGN_IN_NAME = "storytree 0.3";

interface LoginItems { set(item: LoginItem): void }

export function signIn(options: { installed: boolean; file: string; loginItems: LoginItems }) {
  const choice = (): boolean => {
    try {
      const stored = JSON.parse(readFileSync(options.file, "utf8")) as { open?: unknown };
      return stored.open !== false;
    } catch {
      return true;
    }
  };
  const register = (on: boolean): void => options.loginItems.set({ openAtLogin: on, args: ["--background"], name: SIGN_IN_NAME });
  const read = (): SignInState => ({ available: options.installed, on: options.installed && choice() });
  return {
    read,
    apply(): void {
      if (options.installed) register(choice());
    },
    set(on: unknown): SignInState {
      if (!options.installed) throw new Error("Only the installed app can open at sign-in.");
      if (typeof on !== "boolean") throw new Error("Say on or off.");
      mkdirSync(path.dirname(options.file), { recursive: true });
      writeFileSync(options.file, `${JSON.stringify({ open: on })}\n`);
      register(on);
      return read();
    },
  };
}
