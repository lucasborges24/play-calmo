// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
const prettierConfig = require('eslint-config-prettier');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['.expo/*', 'dist/*', 'dist-web/*', '.playwright-mcp/*', 'components/**/*', 'constants/**/*', 'hooks/**/*'],
  },
  prettierConfig,
]);
