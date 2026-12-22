// 打印 vitest JSON 报告里的失败用例，便于对比升级前后。
import { readFileSync } from "node:fs";
const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(`TESTS\t通过 ${report.numPassedTests}\t失败 ${report.numFailedTests}\t跳过 ${report.numPendingTests}`);
for (const file of report.testResults) {
  const name = file.name.split(/[\\/]/).pop();
  if (file.status === "failed" && !file.assertionResults.length) console.log(`TESTFAIL\t${name}\t${file.message.split("\n")[0]}`);
  for (const test of file.assertionResults) if (test.status === "failed") console.log(`TESTFAIL\t${name}\t${test.fullName}\t${(test.failureMessages[0] ?? "").split("\n")[0].slice(0, 200)}`);
}
