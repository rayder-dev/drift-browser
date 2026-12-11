import { t } from "../i18n";

export function profileName(name: string): string {
  const own = /^Person (\d+)$/.exec(name);
  return own ? t("Person {0}", { 0: own[1] }) : name;
}
