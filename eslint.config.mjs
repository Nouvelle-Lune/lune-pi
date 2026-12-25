import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
    globalIgnores([
        "**/dist/**",
        "**/coverage/**",
        "**/.scratch/**",
        "**/.pi/**",
        "**/.docs/**",
        // Agents keep whole checkouts of other branches here.
        "**/.claude/**",
    ]),
    {
        files: ["**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}"],
        extends: [js.configs.recommended],
        languageOptions: {
            globals: globals.node,
        },
        linterOptions: {
            reportUnusedDisableDirectives: "error",
        },
        rules: {
            // Terminal renderers and their fixtures deliberately match ANSI and control bytes.
            "no-control-regex": "off",
        },
    },
    {
        files: ["**/*.{ts,tsx,mts,cts}"],
        extends: [tseslint.configs.recommended],
        rules: {
            "@typescript-eslint/no-unused-vars": [
                "error",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    caughtErrorsIgnorePattern: "^_",
                },
            ],
        },
    },
    {
        // The code that users install. Pi hands an extension its own modules by name, and only these.
        // Any other is found here, where Pi is a development dependency, but not on a user's machine.
        files: ["packages/*/src/**/*.ts", "packages/*/extension.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            regex: "^@earendil-works/[^/]+/(?!(compat|models|oauth|providers/all)$)",
                            message: "Pi does not provide this module to installed extensions.",
                        },
                    ],
                },
            ],
        },
    },
);
