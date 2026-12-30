/** 找出打包后的 .mjs 还在引用什么。只在构建时运行（用到 typescript）。 */
import { isBuiltin } from "node:module";
import ts from "typescript";

function specifierOf(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (!ts.isCallExpression(node)) return undefined;
  const { expression, arguments: args } = node;
  const isImport = expression.kind === ts.SyntaxKind.ImportKeyword;
  // 打包工具会把 require 改名成 __require 之类。
  const isRequire = ts.isIdentifier(expression) && /^_*require\d*$/.test(expression.text);
  return isImport || isRequire ? args[0] : undefined;
}

/** 返回用到的 Node 模块；引用了没有打包进来的东西就抛错，否则到用户电脑上才会报找不到模块。 */
export function readBundleImports(path, code) {
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const builtins = new Set();
  const visit = (node) => {
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      if (!isBuiltin(specifier.text)) {
        throw new Error(`${path}：引用了没有打包进来的 ${specifier.text}`);
      }
      builtins.add(specifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...builtins].sort();
}
