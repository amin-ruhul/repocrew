import js from "@eslint/js";
import ts from "typescript-eslint";

export default [
  { ignores: ["**/dist/**", "coverage/**"] },
  js.configs.recommended,
  ...ts.configs.recommended,
];
