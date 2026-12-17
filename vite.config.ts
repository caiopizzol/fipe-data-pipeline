import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: { ignorePatterns: ["/CHANGELOG.md"] },
  lint: {
    jsPlugins: [
      "./scripts/no-comments.js",
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    ],
    rules: {
      "no-console": "error",
      "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "typescript/no-explicit-any": "error",
      "typescript/no-non-null-assertion": "error",
      "typescript/no-unsafe-argument": "error",
      "typescript/no-unsafe-assignment": "error",
      "typescript/no-unsafe-call": "error",
      "typescript/no-unsafe-member-access": "error",
      "typescript/no-unsafe-return": "error",
      "typescript/switch-exhaustiveness-check": "error",
      "comments/no-comments": "error",
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    options: { denyWarnings: true, typeAware: true, typeCheck: true },
  },
  staged: {
    "*": "vp check --fix",
  },
});
