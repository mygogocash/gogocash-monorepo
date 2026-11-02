import typescriptParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";

const nextDirectiveCompatibility = {
  meta: {
    name: "gogocash-next-directive-compatibility",
    version: "1.0.0",
  },
  rules: {
    "no-img-element": {
      meta: {
        docs: {
          description: "Resolve the existing disabled Next image rule",
        },
        schema: [],
        type: "problem",
      },
      create() {
        return {};
      },
    },
  },
};

/**
 * AST form of the money-arithmetic ban (raw `.reduce` over `.amount`).
 * Production gate is baseline-aware `scripts/lint-money-arithmetic.mjs`
 * (oxlint has no baseline/grandfather for restricted-syntax). This block
 * only covers `lint-fixtures/money-arithmetic/**` so the selector stays
 * proven without forcing a mass refactor of grandfathered call sites.
 */
const moneyArithmeticRestrictedSyntax = [
  "error",
  {
    selector:
      "CallExpression[callee.property.name='reduce'] MemberExpression[property.name=/^amount/]",
    message:
      "Raw .reduce over amount* fields is banned — use @gogocash/contracts sumByCurrency / MinorUnits. CI ratchet: scripts/lint-money-arithmetic.mjs",
  },
];

/** @type {import("eslint").Linter.Config[]} */
const config = [
  {
    ignores: [
      "**/.next/**",
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "**/.turbo/**",
      "**/out/**",
    ],
    linterOptions: {
      reportUnusedDisableDirectives: false,
    },
  },
  {
    files: ["src/**/*.{js,jsx,ts,tsx}", "lint-fixtures/**/*.{js,jsx,ts,tsx}"],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "@next/next": nextDirectiveCompatibility,
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/purity": "error",
      "react-hooks/refs": "error",
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/static-components": "error",
    },
  },
  {
    files: ["lint-fixtures/money-arithmetic/**/*.{js,jsx,ts,tsx}"],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    rules: {
      "no-restricted-syntax": moneyArithmeticRestrictedSyntax,
    },
  },
];

export default config;
