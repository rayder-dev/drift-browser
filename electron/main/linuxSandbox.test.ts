import { describe, expect, it } from "vitest";
import { userNamespacesRefused } from "./linuxSandbox";

const files = (content: Record<string, string>) => (file: string) => content[file] ?? null;

describe("userNamespacesRefused", () => {
  it("is false on a system that allows them", () => {
    expect(userNamespacesRefused(files({}))).toBe(false);
    expect(userNamespacesRefused(files({ "/proc/sys/kernel/apparmor_restrict_unprivileged_userns": "0\n" }))).toBe(false);
    expect(userNamespacesRefused(files({ "/proc/sys/kernel/unprivileged_userns_clone": "1\n", "/proc/sys/user/max_user_namespaces": "15000\n" }))).toBe(false);
  });
  it("is true where AppArmor restricts them", () => {
    expect(userNamespacesRefused(files({ "/proc/sys/kernel/apparmor_restrict_unprivileged_userns": "1\n" }))).toBe(true);
  });
  it("is true where the kernel switches them off", () => {
    expect(userNamespacesRefused(files({ "/proc/sys/kernel/unprivileged_userns_clone": "0\n" }))).toBe(true);
    expect(userNamespacesRefused(files({ "/proc/sys/user/max_user_namespaces": "0\n" }))).toBe(true);
  });
});
