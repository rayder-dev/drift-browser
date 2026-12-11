import ru from "./ru.json";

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
  "Save as PDF…": "Сохранить как PDF…",
  "Reading mode": "Режим чтения",
  "Take screenshot": "Сделать скриншот",
  "No suggestions": "Нет вариантов",
  OK: "ОК",
  "The shortcut was not made": "Ярлык не создан",
  "Drift could not be made the main browser": "Не удалось сделать Drift основным браузером",
  "Drift is running from a temporary folder, so a shortcut would stop working. Install Drift or move its folder first.": "Drift запущен из временной папки, поэтому ярлык перестал бы работать. Установите Drift или перенесите его папку в постоянное место.",
  "Drift is running from a temporary folder, so the system could not find it later. Install Drift or move its folder first.": "Drift запущен из временной папки, и система не нашла бы его позже. Установите Drift или перенесите его папку в постоянное место.",
  Cancel: "Отмена",
  Open: "Открыть",
  "Open this link in another program?": "Открыть ссылку в другой программе?",
  Leave: "Уйти",
  Stay: "Остаться",
  "Leave this page? Changes you made may not be saved.": "Покинуть страницу? Внесённые изменения могут не сохраниться.",
};

const TABLE: Record<string, string> = { ...(ru as Record<string, string>), ...EXTRA };

export function tr(russian: boolean, en: string): string {
  return russian ? (TABLE[en] ?? en) : en;
}
