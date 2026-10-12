import { BaseWindow, dialog } from "electron";

interface Filter {
  name: string;
  extensions: string[];
}

/** The window to attach a file dialog to: the focused one, so it opens in front of it. */
const parent = () => BaseWindow.getFocusedWindow() ?? undefined;

/** A file to open; null when the person cancels. */
export async function pickFile(filters: Filter[]): Promise<string | null> {
  const options = { properties: ["openFile" as const], filters };
  const p = parent();
  const r = p ? await dialog.showOpenDialog(p, options) : await dialog.showOpenDialog(options);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

/** A folder; null when the person cancels. */
export async function pickFolder(): Promise<string | null> {
  const options = { properties: ["openDirectory" as const, "createDirectory" as const] };
  const p = parent();
  const r = p ? await dialog.showOpenDialog(p, options) : await dialog.showOpenDialog(options);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

/** Where to save a file, starting from `defaultName`; null when the person cancels. */
export async function pickSavePath(defaultName: string, filters: Filter[]): Promise<string | null> {
  const options = { defaultPath: defaultName, filters };
  const p = parent();
  const r = p ? await dialog.showSaveDialog(p, options) : await dialog.showSaveDialog(options);
  return r.canceled || !r.filePath ? null : r.filePath;
}
