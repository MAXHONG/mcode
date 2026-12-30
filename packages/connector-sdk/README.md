# @mcode-dev/connector-sdk

Write a connector plugin that brings your company's documents (and messages) into [Mcode](https://github.com/MAXHONG/mcode). No runtime dependencies: bundle it with your code into a single `.mjs` file.

写一个连接器插件，把公司文档（和消息）接入 Mcode。没有运行时依赖，和你的代码一起打包成一个 `.mjs` 文件。

```ts
import { ConnectorError, defineConnector, request } from "@mcode-dev/connector-sdk";

defineConnector({
  async signIn(req, prompter, context) {
    /* ask the user to sign in; return identity, grants and secrets */
  },
  open(context) {
    return {
      documents: {
        /* listSources, resolveLink, list, verify, open */
      },
    };
  },
});
```

Check a built plugin the way Mcode would run it (same permission limits, same timeouts):

```sh
npx mcode-connector-check ./my-plugin --account ./account.json
```

The check also compares `plugin.json` with your program: documents, search or messages that it declares but does not implement fail. It never sends a message. The type of each entry in `connectors` is `ConnectorManifest`.

检查命令还会对照 `plugin.json` 和你的程序：声明了文档、搜索或收消息却没有实现，算失败。它不会真的发消息。`connectors` 里每一项的类型是 `ConnectorManifest`。

- Guide: [中文](https://github.com/MAXHONG/mcode/blob/main/docs/connectors/connector-plugin-guide.md) · [English](https://github.com/MAXHONG/mcode/blob/main/docs/connectors/connector-plugin-guide.en.md)
- Working example: [`connector-plugins/webdav-drive`](https://github.com/MAXHONG/mcode/tree/main/connector-plugins/webdav-drive)

## Versions

The major version is the connector protocol version. Set `engines.connector` in `plugin.json` to the version you build against, for example `"^1.0.0"`.

主版本号就是连接器协议的版本。`plugin.json` 里的 `engines.connector` 写你构建时用的版本，例如 `"^1.0.0"`。
