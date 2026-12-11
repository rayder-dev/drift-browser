import type { MascotSeason } from "./ipcApi";

export type Season = "standard" | "winter" | "spring" | "summer" | "autumn";

export function seasonOf(date: Date): Exclude<Season, "standard"> {
  const month = date.getMonth();
  if (month === 11 || month <= 1) return "winter";
  if (month <= 4) return "spring";
  if (month <= 7) return "summer";
  return "autumn";
}

export function resolveSeason(choice: MascotSeason, now: Date = new Date()): Season {
  return choice === "auto" ? seasonOf(now) : choice;
}
