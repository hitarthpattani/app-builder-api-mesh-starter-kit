/** @type {import('prettier').Config} */
export default {
  printWidth: 100,
  tabWidth: 2,
  useTabs: false,
  semi: true,
  singleQuote: true,
  quoteProps: 'as-needed',
  trailingComma: 'all',
  bracketSpacing: true,
  arrowParens: 'always',
  endOfLine: 'lf',
  // mesh.json and other config JSON should keep stable formatting
  overrides: [
    {
      files: ['*.json', '*.graphql'],
      options: {
        printWidth: 80,
      },
    },
  ],
};
