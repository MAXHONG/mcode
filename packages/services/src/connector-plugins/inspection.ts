import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import { type ConnectorDeclaration, readDeclarations } from "./declaration.js";
import {
  hashPackage,
  listPackage,
  PackageError,
  type PackageListing,
  parseManifest,
  readManifest,
  resolveProgram,
} from "./packageFiles.js";
import { reasons } from "./reasons.js";

interface UsableConnector {
  state: "ok";
  id: string;
  descriptor: ConnectorDescriptor;
  hosts: readonly string[];
  /** 程序文件的真实路径。 */
  entry: string;
}

interface UnusableConnector {
  state: "incompatible" | "invalid";
  id: string;
  reason: ConnectorText;
}

export interface PackageInspection {
  /** 插件目录的真实路径。 */
  root: string;
  /** 整个插件的内容摘要；没能算出来时为空字符串。 */
  digest: string;
  connectors: ReadonlyArray<UsableConnector | UnusableConnector>;
}

/** 检查插件的内容。文件的大小和时间都没有变时，沿用上次算好的结果。 */
export class PackageInspector {
  private readonly known = new Map<string, { stamp: string; inspection: PackageInspection }>();

  async inspect(plugin: { id: string; rootPath: string }): Promise<PackageInspection> {
    const key = `${plugin.id}\0${plugin.rootPath}`;
    try {
      const listing = await listPackage(plugin.rootPath);
      const known = this.known.get(key);
      if (known?.stamp === listing.stamp) return known.inspection;
      const inspection = await inspectContent(plugin.id, listing);
      this.known.set(key, { stamp: listing.stamp, inspection });
      return inspection;
    } catch (error) {
      this.known.delete(key);
      const reason = error instanceof PackageError ? error.reason : reasons.packageUnreadable();
      return rejected(plugin, reason);
    }
  }

  /** 下次检查时重新读全部内容，不看时间。 */
  forget(): void {
    this.known.clear();
  }
}

async function inspectContent(
  pluginId: string,
  listing: PackageListing,
): Promise<PackageInspection> {
  const { digest, manifest } = await hashPackage(listing);
  const connectors = await Promise.all(
    readDeclarations(pluginId, parseManifest(manifest)).map((declaration) =>
      locateProgram(listing.root, declaration),
    ),
  );
  return { root: listing.root, digest, connectors };
}

async function locateProgram(
  root: string,
  declaration: ConnectorDeclaration,
): Promise<UsableConnector | UnusableConnector> {
  if (declaration.state !== "ok") return declaration;
  const { id, descriptor, hosts, main } = declaration;
  try {
    return { state: "ok", id, descriptor, hosts, entry: await resolveProgram(root, main) };
  } catch (error) {
    if (!(error instanceof PackageError)) throw error;
    return { state: "invalid", id, reason: error.reason };
  }
}

/** 整个插件都不能用。plugin.json 还读得懂时，仍然按里面写的连接器逐个说明。 */
async function rejected(
  plugin: { id: string; rootPath: string },
  reason: ConnectorText,
): Promise<PackageInspection> {
  const declarations = readDeclarations(plugin.id, await readManifest(plugin.rootPath));
  return {
    root: plugin.rootPath,
    digest: "",
    connectors: declarations.map(({ id }) => ({ state: "invalid", id, reason })),
  };
}
