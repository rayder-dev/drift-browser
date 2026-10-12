// Port of src-tauri/src/safe_name.rs: whether a name may become a file inside a directory this app owns.
// Several places take a name from somewhere they do not control (a theme's manifest, a plugin's
// scripts) and join it onto a path; `path.join` honours `..`, so the check comes before the join.

/** True for a name that is a single, ordinary file name: no separators, no drive letter, no dot entries, no control characters. */
export function isPlainFileName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes(":") &&
    name !== "." &&
    name !== ".." &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f-\u009f]/.test(name)
  );
}
