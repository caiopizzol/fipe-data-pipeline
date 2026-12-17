import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: { ignorePatterns: ["/CHANGELOG.md"] },
  lint: {
    jsPlugins: [
      "./scripts/no-comments.js",
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    ],
    rules: { "comments/no-comments": "error", "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  staged: {
    "*": "vp check --fix",
  },
});
