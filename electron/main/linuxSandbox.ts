import fs from "node:fs";

export function userNamespacesRefused(read: (file: string) => string | null): boolean {
  const is = (file: string, value: string) => read(file)?.trim() === value;
  return (
    is("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "1") ||
    is("/proc/sys/kernel/unprivileged_userns_clone", "0") ||
    is("/proc/sys/user/max_user_namespaces", "0")
  );
}

export function thisSystemRefusesUserNamespaces(): boolean {
  if (process.platform !== "linux") return false;
  return userNamespacesRefused((file) => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
  });
}
