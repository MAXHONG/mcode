/** 插件的名称可能带字母，嵌进中文句子后和前后的汉字隔开一格：“连接 WebDAV 网盘”。 */
export function spaceLatin(text: string): string {
  return text.replace(
    /\p{Script=Han}(?=[A-Za-z0-9])|[A-Za-z0-9](?=\p{Script=Han})/gu,
    (character) => `${character} `,
  );
}
