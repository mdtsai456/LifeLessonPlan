import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const ICONS = '@phosphor-icons/react'

// Rules of docs/design.md and docs/state-machines.md that a linter can hold.
const house = {
  rules: {
    'icon-attributes': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          missing: '圖示 <{{name}}> 要有 {{attribute}}（docs/design.md「圖示」）。',
        },
      },
      create(context) {
        const icons = new Set(['Icon'])
        return {
          ImportDeclaration(node) {
            if (node.source.value !== ICONS) return
            for (const specifier of node.specifiers) icons.add(specifier.local.name)
          },
          JSXOpeningElement(node) {
            if (node.name.type !== 'JSXIdentifier' || !icons.has(node.name.name)) return
            const attributes = node.attributes.filter((each) => each.type === 'JSXAttribute')
            const weight = attributes.find((each) => each.name.name === 'weight')
            if (weight?.value?.value !== 'fill')
              context.report({
                node,
                messageId: 'missing',
                data: { name: node.name.name, attribute: 'weight="fill"' },
              })
            if (!attributes.some((each) => each.name.name === 'aria-hidden'))
              context.report({
                node,
                messageId: 'missing',
                data: { name: node.name.name, attribute: 'aria-hidden' },
              })
          },
        }
      },
    },
  },
}

const banned = (names, message) => ({ group: names, message })

export default tseslint.config(
  { ignores: ['dist', 'coverage'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: { globals: globals.browser },
    plugins: { house },
    rules: {
      'house/icon-attributes': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            banned(
              [
                'tailwindcss',
                'tailwindcss/*',
                'styled-components',
                '@emotion/*',
                '@mui/*',
                'antd',
                '@chakra-ui/*',
                '@radix-ui/*',
                '@headlessui/*',
                '*.module.css',
              ],
              '樣式只寫在 src/index.css，不用 Tailwind、元件庫或 CSS-in-JS（docs/design.md）。',
            ),
            banned(
              ['framer-motion', 'motion', 'motion/*', 'gsap', '@react-spring/*', 'react-spring'],
              '動態效果只用 CSS 的 transition 與 animation（docs/design.md）。',
            ),
            banned(
              [
                'xstate',
                '@xstate/*',
                'redux',
                'react-redux',
                '@reduxjs/*',
                'zustand',
                'jotai',
                'recoil',
                'mobx',
                'mobx-react*',
              ],
              '狀態用頁面自己的型別與 step()，不用狀態管理套件（docs/state-machines.md）。',
            ),
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: `ImportDeclaration[source.value='${ICONS}'] > :matches(ImportNamespaceSpecifier, ImportDefaultSpecifier)`,
          message: '逐一引入用到的圖示，不要整包引入。',
        },
        {
          selector: "JSXOpeningElement[name.name='select']",
          message:
            '不用原生的 <select>：固定的幾個選項用 .segmented，其餘用 Menu（docs/design.md）。',
        },
        {
          selector: "JSXAttribute[name.name='style']",
          message: '樣式寫成 src/index.css 的 class，顏色用變數，不寫行內樣式（docs/design.md）。',
        },
        {
          selector:
            "VariableDeclarator[init.callee.name='useState'] > ArrayPattern > Identifier:first-child[name=/^(is)?(busy|loading|saving|submitting|sending|pending|working)$/i]",
          message:
            '「正在做什麼」寫成一個有 status 的型別，不用分開的布林值（docs/state-machines.md）。',
        },
        {
          selector: 'CallExpression[callee.property.name=/ByTestId$/]',
          message: '用角色與文字找元素，不用 test id（docs/design.md）。',
        },
        {
          selector: "JSXAttribute[name.name='data-testid']",
          message: '用角色與文字找元素，不用 test id（docs/design.md）。',
        },
      ],
    },
  },
)
