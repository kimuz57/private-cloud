import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { FlatCompat } from '@eslint/eslintrc';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    ignores: ['.next/**', 'node_modules/**', 'coverage/**'],
  },
  {
    rules: {
      // Hard ban on localStorage and sessionStorage across the entire codebase
      'no-restricted-globals': [
        'error',
        {
          name: 'localStorage',
          message: 'Cookie-only state policy: localStorage is strictly prohibited.',
        },
        {
          name: 'sessionStorage',
          message: 'Cookie-only state policy: sessionStorage is strictly prohibited.',
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'window',
          property: 'localStorage',
          message: 'Cookie-only state policy: window.localStorage is strictly prohibited.',
        },
        {
          object: 'window',
          property: 'sessionStorage',
          message: 'Cookie-only state policy: window.sessionStorage is strictly prohibited.',
        },
        {
          object: 'globalThis',
          property: 'localStorage',
          message: 'Cookie-only state policy: globalThis.localStorage is strictly prohibited.',
        },
        {
          object: 'globalThis',
          property: 'sessionStorage',
          message: 'Cookie-only state policy: globalThis.sessionStorage is strictly prohibited.',
        },
      ],
    },
  },
];

export default eslintConfig;
