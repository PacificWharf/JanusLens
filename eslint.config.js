import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import jest from 'eslint-plugin-jest'
import jsdoc from 'eslint-plugin-jsdoc'
import prettier from 'eslint-plugin-prettier/recommended'
import tseslint from 'typescript-eslint'

const typescriptFiles = ['src/**/*.ts', 'tests/**/*.ts']
const unusedVars = [
    'error',
    {
        args: 'after-used',
        argsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        caughtErrors: 'none'
    }
]
const useBeforeDefine = ['error', { functions: false }]

export default defineConfig([
    globalIgnores(['dist/**', 'coverage/**']),
    {
        files: [...typescriptFiles, '*.config.js'],
        extends: [js.configs.recommended],
        rules: {
            'no-var': 'error',
            'prefer-const': ['error', { destructuring: 'all' }],
            'no-unused-vars': unusedVars,
            'no-shadow': 'error',
            'no-use-before-define': useBeforeDefine,
            eqeqeq: ['error', 'always', { null: 'ignore' }],
            curly: ['error', 'multi-line'],
            'dot-notation': 'error',
            'no-eval': 'error',
            'no-implied-eval': 'error',
            'no-new-func': 'error',
            'no-return-assign': ['error', 'always'],
            'no-param-reassign': ['error', { props: false }],
            'no-alert': 'warn',
            'no-console': 'warn',
            'no-debugger': 'error',
            'no-continue': 'error',
            'no-else-return': ['error', { allowElseIf: false }],
            'no-lonely-if': 'error',
            'no-underscore-dangle': ['error', { allow: ['_meta'], allowAfterThis: true }],
            'no-plusplus': ['error', { allowForLoopAfterthoughts: true }],
            'no-duplicate-imports': 'error',
            'prefer-template': 'error',
            'object-shorthand': 'error',
            'prefer-destructuring': ['error', { array: false, object: true }],
            'no-loop-func': 'error',
            'consistent-return': 'error',
            'no-restricted-syntax': [
                'error',
                'ForInStatement',
                'LabeledStatement',
                'WithStatement'
            ],
            'no-throw-literal': 'error',
            'no-multi-assign': 'error',
            'no-bitwise': 'error',
            'no-nested-ternary': 'error'
        }
    },
    {
        files: typescriptFiles,
        extends: [tseslint.configs.recommended, jsdoc.configs['flat/recommended-tsdoc-error']],
        settings: {
            jsdoc: { tagNamePreference: { template: 'typeParam' } }
        },
        rules: {
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': unusedVars,
            'no-shadow': 'off',
            '@typescript-eslint/no-shadow': 'error',
            'no-use-before-define': 'off',
            '@typescript-eslint/no-use-before-define': useBeforeDefine,
            'no-loop-func': 'off',
            '@typescript-eslint/no-loop-func': 'error',
            'jsdoc/check-tag-names': ['error', { typed: true, definedTags: ['defaultValue'] }],
            'jsdoc/require-jsdoc': [
                'error',
                {
                    checkConstructors: false,
                    require: {
                        FunctionDeclaration: true,
                        ClassDeclaration: true,
                        MethodDefinition: true,
                        ArrowFunctionExpression: false,
                        FunctionExpression: false
                    }
                }
            ],
            'jsdoc/require-description': 'error',
            'jsdoc/require-hyphen-before-param-description': ['error', 'always'],
            'jsdoc/tag-lines': ['error', 'any', { startLines: 1 }]
        }
    },
    {
        files: ['src/cli.ts'],
        rules: { 'no-console': 'off' }
    },
    {
        files: ['tests/**/*.ts'],
        plugins: { jest },
        rules: {
            ...jest.configs['flat/recommended'].rules,
            'jest/expect-expect': 'off',
            'jest/prefer-to-have-length': 'warn'
        }
    },
    prettier
])
