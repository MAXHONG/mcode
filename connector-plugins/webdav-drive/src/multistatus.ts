import { ConnectorError } from "@mcode-dev/connector-sdk";
import { pathSegments } from "./remotePath.js";
import { childOf, childrenOf, parseXml, type XmlElement } from "./xml.js";

const DAV = "DAV:";
const OWNCLOUD = "http://owncloud.org/ns";

/** 只要这几项：有的服务器对 allprop 会现算校验和，很慢。fileid 用来拼 Nextcloud 的网页链接。 */
export const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="${OWNCLOUD}"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/><oc:fileid/></d:prop></d:propfind>`;

export interface ResourceFacts {
  folder: boolean;
  etag: string | null;
  /** 毫秒；服务器没有给时为 0。 */
  modifiedAt: number;
  sizeBytes: number | null;
  /** Nextcloud、ownCloud 的文件编号。 */
  fileId: string | null;
}

export interface Resource {
  segments: string[];
  /** 单独给这一项的状态，例如 403、508；正常时为 200。 */
  status: number;
  facts: ResourceFacts | null;
}

export function parseMultistatus(body: Uint8Array, contentType: string | null): Resource[] {
  const root = parseXml(decode(body, contentType));
  if (root.name !== `${DAV} multistatus`) throw new ConnectorError("platform-changed");
  return childrenOf(root, `${DAV} response`).flatMap((response) => {
    const href = childOf(response, `${DAV} href`)?.text;
    if (href === undefined) throw new ConnectorError("platform-changed");
    const segments = pathSegments(href);
    // 带“..”的地址可能指到用户填的位置外面，丢掉。
    return segments ? [{ segments, ...readResponse(response) }] : [];
  });
}

function readResponse(response: XmlElement): Pick<Resource, "status" | "facts"> {
  const own = childOf(response, `${DAV} status`);
  const found = childrenOf(response, `${DAV} propstat`).find(
    (propstat) => statusOf(childOf(propstat, `${DAV} status`)) === 200,
  );
  const properties = childOf(found, `${DAV} prop`);
  return {
    status: own ? statusOf(own) : 200,
    facts: properties ? readFacts(properties) : null,
  };
}

function readFacts(properties: XmlElement): ResourceFacts {
  const value = (name: string) => childOf(properties, name)?.text.trim() || null;
  const type = childOf(properties, `${DAV} resourcetype`);
  const modifiedAt = Date.parse(value(`${DAV} getlastmodified`) ?? "");
  const size = value(`${DAV} getcontentlength`);
  return {
    folder: childOf(type, `${DAV} collection`) !== undefined,
    etag: value(`${DAV} getetag`),
    modifiedAt: Number.isFinite(modifiedAt) ? Math.max(0, modifiedAt) : 0,
    sizeBytes: size && /^\d{1,15}$/u.test(size) ? Number(size) : null,
    fileId: value(`${OWNCLOUD} fileid`),
  };
}

/** “HTTP/1.1 200 OK”。少数服务器不写，按成功处理。 */
function statusOf(element: XmlElement | undefined): number {
  const text = element?.text.trim();
  if (!text) return 200;
  const [, code] = /^HTTP\/[\d.]+\s+(\d{3})/iu.exec(text) ?? [];
  if (!code) throw new ConnectorError("platform-changed");
  return Number(code);
}

/** 几乎都是 UTF-8；声明了别的编码就按声明的读，读不懂时不猜。 */
function decode(body: Uint8Array, contentType: string | null): string {
  const start = new TextDecoder("latin1").decode(body.subarray(0, 200));
  const label =
    /charset\s*=\s*"?([\w.:-]+)/iu.exec(contentType ?? "")?.[1] ??
    /^[^<]{0,3}<\?xml[^>]*\sencoding\s*=\s*["']([\w.:-]+)/iu.exec(start)?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(label, { fatal: true }).decode(body);
  } catch {
    throw new ConnectorError("platform-changed");
  }
}
