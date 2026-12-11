import { BaseWindow, dialog } from "electron";

interface Filter {
  name: string;
  extensions: string[];
}

const parent = () => BaseWindow.getFocusedWindow() ?? undefined;

export const testPicks: { file?: string | null; folder?: string | null; save?: string | null } = {};

export async function pickFile(filters: Filter[]): Promise<string | null> {
  if (testPicks.file !== undefined) return testPicks.file;
  const options = { properties: ["openFile" as const], filters };
  const p = parent();
  const r = p ? await dialog.showOpenDialog(p, options) : await dialog.showOpenDialog(options);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

export async function pickFolder(): Promise<string | null> {
  if (testPicks.folder !== undefined) return testPicks.folder;
  const options = { properties: ["openDirectory" as const, "createDirectory" as const] };
  const p = parent();
  const r = p ? await dialog.showOpenDialog(p, options) : await dialog.showOpenDialog(options);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

export async function pickSavePath(defaultName: string, filters: Filter[]): Promise<string | null> {
  if (testPicks.save !== undefined) return testPicks.save;
  const options = { defaultPath: defaultName, filters };
  const p = parent();
  const r = p ? await dialog.showSaveDialog(p, options) : await dialog.showSaveDialog(options);
  return r.canceled || !r.filePath ? null : r.filePath;
}

export function showFailure(title: string, detail: string, okLabel: string): void {
  const options = { type: "warning" as const, message: title, detail, buttons: [okLabel], noLink: true };
  const p = parent();
  void (p ? dialog.showMessageBox(p, options) : dialog.showMessageBox(options)).catch(() => undefined);
}
