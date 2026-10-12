import ru from "./ru.json";

// Port of src-tauri/src/ui_text.rs: the browser's own strings (context menu, error pages, warnings),
// written in English and translated by looking the English up. A string with no entry stays English.
// ru.json comes from the Rust table (scripts/extract-ui-text.mjs); EXTRA holds strings added since.

const EXTRA: Record<string, string> = {
  Back: "Назад",
  Forward: "Вперёд",
  Reload: "Обновить",
  Undo: "Отменить",
  Redo: "Повторить",
  Cut: "Вырезать",
  Copy: "Копировать",
  Paste: "Вставить",
  "Select all": "Выделить всё",
  "Copy link address": "Копировать адрес ссылки",
  "Save link as…": "Сохранить ссылку как…",
  "Open image in new tab": "Открыть изображение в новой вкладке",
  "Copy image": "Копировать изображение",
  "Copy image address": "Копировать адрес изображения",
  "Save image as…": "Сохранить изображение как…",
  "Print…": "Печать…",
  "Save as…": "Сохранить как…",
  "No suggestions": "Нет вариантов",
};

const TABLE: Record<string, string> = { ...(ru as Record<string, string>), ...EXTRA };

/** `en` in the interface language: Russian when `russian` is true and the string has a translation. */
export function tr(russian: boolean, en: string): string {
  return russian ? (TABLE[en] ?? en) : en;
}
