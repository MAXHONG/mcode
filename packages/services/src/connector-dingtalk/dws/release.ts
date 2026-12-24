/**
 * 钉钉官方命令行工具 dws 的固定版本。校验值抄自 npm 元数据和官方分包里的归档，任何一项对不上都不使用。
 * 换版本时三组数值要一起换；分包的 latest 标签停在更早的版本，不能按标签取。
 */
export const DWS_VERSION = "1.0.73";

export interface DwsRelease {
  /** npm 分包名里的平台。 */
  platform: string;
  /** 分包（tgz）的 sha512，base64。 */
  packageSha512: string;
  archive: { name: string; sha256: string; bytes: number };
  executable: { name: string; sha256: string; bytes: number };
  /** Linux 版动态链接 glibc，由它启动；Alpine 等系统没有，装了也运行不了。 */
  loader?: string;
}

const RELEASES: readonly DwsRelease[] = [
  {
    platform: "darwin-arm64",
    packageSha512:
      "YLPgH4XPRPL3uXMlOpE3WxfdMv52ya4ZKA0nmYVUpdK0XpOdO/FeNCYH7cmG59kYcxF8mk4knrYNqoN4H3dFmg==",
    archive: {
      name: "dws-darwin-arm64.tar.gz",
      sha256: "82f826bef292f54b34f216a60e880234a5d794142e90d9c239b208a912d40a6d",
      bytes: 18_536_092,
    },
    executable: {
      name: "dws",
      sha256: "2985691cd0dff8fc5778552e2a1b61517bece3dfb3720786836f4f01bd93ad02",
      bytes: 50_605_120,
    },
  },
  {
    platform: "darwin-x64",
    packageSha512:
      "xwxVO3UanjREnLN+WvG0vTQV3X6ot7x7LFE+XaGv8gm0Bc9EP9eQyyBnGQF6PKjpFUi4A83HSDozAAWgnaoGXg==",
    archive: {
      name: "dws-darwin-amd64.tar.gz",
      sha256: "fdc3c7bbe7739f5fc33975fef030daf8b558797e3c05c098331e7840ccd0f884",
      bytes: 20_420_861,
    },
    executable: {
      name: "dws",
      sha256: "9723abce893360ce4fa99a6f9146b3501f351f25cf4fae303ac1721b54737f7a",
      bytes: 54_585_280,
    },
  },
  {
    platform: "linux-arm64",
    packageSha512:
      "/f5hbzcrhcXlSzmxuTEmBzTdgTwyZW/GsIeNcYp2PdS6cabChYL8jw9IL9PkWCKPlNC1XrpCgp7u+anDU+5+nQ==",
    archive: {
      name: "dws-linux-arm64.tar.gz",
      sha256: "246735f0301f440e7f0539ec37f5a36da8d552a96a51bf340abf779b035b4874",
      bytes: 19_656_199,
    },
    executable: {
      name: "dws",
      sha256: "6ae6815917b4ee797e7ea0a96ee974be61f0499046b1eaed7bb6b2df25331747",
      bytes: 60_269_080,
    },
    loader: "/lib/ld-linux-aarch64.so.1",
  },
  {
    platform: "linux-x64",
    packageSha512:
      "tQUjUDaNvoeUjkTDPzJCo2wcNCCzCy8r8+FVZ7A2pXMPTDiBOqpJrQMofZZ5zRbNERVKcJ98GMGrJQG9PSwGGA==",
    archive: {
      name: "dws-linux-amd64.tar.gz",
      sha256: "6234addaf2f46f077b3e7b1f25ec488cc0de6efa440164c72d4133b9353ec325",
      bytes: 21_000_888,
    },
    executable: {
      name: "dws",
      sha256: "e0f7c3d5424ed65b4f884ea7ccd74abc6d95e501c772c3a6c20200a49b45c987",
      bytes: 63_425_936,
    },
    loader: "/lib64/ld-linux-x86-64.so.2",
  },
  {
    platform: "win32-arm64",
    packageSha512:
      "sJg1FPO5Ea9AlIr5yJJFZsO43NraBLJLrby4SaVAGRnpmN9JZ/h5PohVpJ0Cr4hVrFMzgDGsd0wHhnekLEA/Cw==",
    archive: {
      name: "dws-windows-arm64.zip",
      sha256: "d6c784ab7d3b924b3674955bcd7db403b33744c6e326cfc6f62d1819cfacf191",
      bytes: 19_680_592,
    },
    executable: {
      name: "dws.exe",
      sha256: "5e5f0f15a7fe91cada9bf03b2b4a73c161417203acad5cdc02f81c12471ccde3",
      bytes: 56_493_056,
    },
  },
  {
    platform: "win32-x64",
    packageSha512:
      "dvvKA4/6/bjUczky8gFJ6d4DUXtyQ6NPslkV4vSqWfl2wOaXcoLLJJWVGoptab4qVVu05wuI8+fnzvfPH2RI2A==",
    archive: {
      name: "dws-windows-amd64.zip",
      sha256: "a90d6322215adcadd8e3e340300731b6f706683741e1556b2c8ecf9fe330e0b4",
      bytes: 26_196_290,
    },
    executable: {
      name: "dws.exe",
      sha256: "9daa1b93979285280b9accc54fc267b591c5bb720d0c2961eef82a087fb22e6f",
      bytes: 61_556_224,
    },
  },
];

export function releaseFor(platform: string): DwsRelease | null {
  return RELEASES.find((release) => release.platform === platform) ?? null;
}

/** 这台电脑要下载多少兆，写给用户看；官方没有这个系统的版本时为 null。 */
export function toolMegabytes(): number | null {
  const release = releaseFor(`${process.platform}-${process.arch}`);
  return release && Math.round(release.archive.bytes / 1e6);
}
