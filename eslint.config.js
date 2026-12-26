import solid from "eslint-plugin-solid";
import tseslint from "typescript-eslint";

export default tseslint.config({
  files: ["src/**/*.{ts,tsx}"],
  ignores: ["src/mock/**"],
  extends: [tseslint.configs.recommendedTypeChecked, solid.configs["flat/typescript"]],
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  linterOptions: { reportUnusedDisableDirectives: "error" },
  rules: {
    "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    // The two fields have no replacement in the web view of macOS.
    "@typescript-eslint/no-deprecated": ["error", { allow: [{ from: "lib", name: ["keyCode", "platform"] }] }],
    "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
    "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
    // The code passes accessors and props to its own query functions, and this rule reports each of them.
    "solid/reactivity": "off",
    // The answers of the sidecar and of the language servers have no types.
    "@typescript-eslint/no-unsafe-argument": "off",
    "@typescript-eslint/no-unsafe-assignment": "off",
    "@typescript-eslint/no-unsafe-call": "off",
    "@typescript-eslint/no-unsafe-member-access": "off",
    "@typescript-eslint/no-unsafe-return": "off",
    "@typescript-eslint/no-base-to-string": "off",
    "@typescript-eslint/restrict-template-expressions": "off",
    "@typescript-eslint/unbound-method": "off",
    // Many mocks are async functions without an await.
    "@typescript-eslint/require-await": "off",
    // The tests use it, so the type check allows it.
    "no-restricted-properties": ["error", { object: "Promise", property: "withResolvers", message: "The web view of macOS 13.3 does not have it." }],
  },
}, {
  files: ["src/**/*.test.{ts,tsx}"],
  rules: {
    // Tests narrow query results, wait for values that can be synchronous, and throw strings as Tauri does.
    "no-restricted-properties": "off",
    "@typescript-eslint/await-thenable": "off",
    "@typescript-eslint/no-explicit-any": "off",
    "@typescript-eslint/no-unnecessary-type-assertion": "off",
    "@typescript-eslint/only-throw-error": "off",
    "@typescript-eslint/restrict-plus-operands": "off",
  },
});
