import { omitCompanySites } from "@mcode/shared";

/** 设置文件本身，以及写入时的临时文件和损坏后留下的副本。 */
export function isSettingsArchivePath(archivePath: string): boolean {
  return /(?:^|\/)\.?setting\.json/.test(archivePath);
}

/** 日志包里的设置去掉公司网址。文件坏了又带有这一项时返回 null，整个文件不进日志包。 */
export function settingsForLogArchive(content: string): string | null {
  try {
    return JSON.stringify(omitCompanySites(JSON.parse(content)), null, 2);
  } catch {
    return content.includes("companySites") ? null : content;
  }
}
