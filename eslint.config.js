import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    ignores: [
      'dist/**',
      'android/**',
      'node_modules/**',
      'server/**',
      'test_server.js',
      '.kiro/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    settings: {
      react: { version: 'detect' },
    },
    plugins: {
      react,
      'react-hooks': reactHooks,
    },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      // Not needed with the automatic JSX runtime used by @vitejs/plugin-react.
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
    },
  },
  {
    // Text below 12 px is not allowed; use `text-xs` or larger.
    files: ['src/**/*.{js,jsx}'],
    ignores: ['**/*.test.{js,jsx}', 'src/test/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXAttribute Literal[value=/text-\\[(9|10|11)px\\]/]',
          message: 'Text smaller than 12 px is not allowed; use text-xs or larger.',
        },
        {
          selector: 'JSXAttribute TemplateElement[value.raw=/text-\\[(9|10|11)px\\]/]',
          message: 'Text smaller than 12 px is not allowed; use text-xs or larger.',
        },
      ],
    },
  },
  {
    files: ['**/*.test.{js,jsx,mjs}', 'src/test/**', 'tests/**'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.vitest,
      },
    },
  },
  {
    files: ['public/*-sw.js'],
    languageOptions: {
      globals: {
        ...globals.serviceworker,
      },
    },
  },
];
