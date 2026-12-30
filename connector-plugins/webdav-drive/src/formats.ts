import { type DocumentFormat, documentFormatOf } from "@mcode-dev/connector-sdk";

/** 图片、音视频、压缩包、程序和系统文件不登记：资料库用不上，只会把标题列表冲得很长。 */
const IGNORED_EXTENSIONS = new Set(
  [
    "jpg jpeg png gif bmp webp tif tiff heic heif svg ico raw cr2 nef arw psd ai eps",
    "mp3 wav flac aac m4a ogg wma mp4 m4v mov avi mkv wmv flv webm mpg mpeg ts m3u8 srt",
    "zip rar 7z tar gz tgz bz2 xz zst iso dmg pkg deb rpm apk ipa msi exe dll so dylib jar",
    "ttf otf woff woff2 bin dat db sqlite bak tmp part crdownload lnk torrent",
  ].flatMap((line) => line.split(" ")),
);
const SYSTEM_NAMES = new Set([
  "thumbs.db",
  "desktop.ini",
  "@eadir",
  "#recycle",
  "$recycle.bin",
  "__macosx",
]);

/** 以点开头的隐藏文件和文件夹、Office 打开文件时留下的“~$”文件、系统自己建的都跳过。 */
export function isIgnored(name: string): boolean {
  return name.startsWith(".") || name.startsWith("~$") || SYSTEM_NAMES.has(name.toLowerCase());
}

/** ignored：不登记；null：登记标题和链接，但读不了内容。 */
export function formatOfFile(name: string): DocumentFormat | null | "ignored" {
  if (isIgnored(name)) return "ignored";
  const format = documentFormatOf(name);
  if (format) return format;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return IGNORED_EXTENSIONS.has(extension) ? "ignored" : null;
}
