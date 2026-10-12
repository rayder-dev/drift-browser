import js from "@eslint/js";
import globals from "globals";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules", "src-tauri/target", "examples"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
      "jsx-a11y": jsxA11y,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Keyboard-accessibility rules are errors, not warnings: the audit
      // found the entire app was mouse-only (zero `tabIndex` in `src/`),
      // and these rules are what stop that from regressing.
      ...jsxA11y.flatConfigs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      // The React Compiler rules shipped in eslint-plugin-react-hooks v7
      // (`set-state-in-effect`, `refs`, `purity`) flag ~13 pre-existing
      // deliberate state-synchronisation patterns, concentrated in
      // TabSystemContext. Satisfying them is a genuine modernisation worth
      // doing, but it is a behavioural refactor of the most
      // regression-sensitive code in the app and is out of scope of the
      // audit that prompted this config. Kept visible as warnings rather
      // than silenced, so the debt is tracked rather than hidden.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/purity": "warn",
      // `no-autofocus` exists because autofocus on page load is
      // disorienting. Every use here is the opposite case — focusing the
      // input of a dialog/inline-rename field at the moment the user
      // opened it, which is the recommended behaviour for a modal and is
      // what the focus-management work in this same pass relies on.
      "jsx-a11y/no-autofocus": "off",
      // Unused values are an error, but an underscore prefix is the
      // project's existing convention for a deliberately-ignored binding
      // (destructured rest, unused catch parameter).
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Test files run under Node/jsdom and use vitest's globals.
    files: ["**/*.test.{ts,tsx}", "vitest.setup.ts"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
);
