/**
 * Shared Prettier configuration for the SpeechAI monorepo.
 * Referenced via the root package.json `"prettier": "@ovozai/config/prettier"`.
 * @type {import("prettier").Config}
 */
export default {
  semi: true,
  singleQuote: false,
  trailingComma: "all",
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  endOfLine: "lf",
  arrowParens: "always",
  bracketSpacing: true,
};
