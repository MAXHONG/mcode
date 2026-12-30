import {
  ConnectorError,
  type ConnectorSession,
  type ConnectorSessionContext,
  defineConnector,
} from "@mcode-dev/connector-sdk";
import { WebDavClient } from "./client.js";
import { listDocuments } from "./listing.js";
import { openDocument } from "./openDocument.js";
import { readAccount, signIn } from "./signIn.js";
import { listSources, resolveLink } from "./sources.js";
import { verifyDocuments } from "./verify.js";

defineConnector({ signIn, open: openSession });

function openSession(context: ConnectorSessionContext): ConnectorSession {
  /** 换过密码后 Mcode 会重新打开会话，所以读一次就够。没读成时下次再读。 */
  let client: Promise<WebDavClient> | null = null;
  const connect = () => {
    client ??= createClient(context).catch((error: unknown) => {
      client = null;
      throw error;
    });
    return client;
  };
  return {
    documents: {
      listSources: async (cursor, signal) => listSources(await connect(), cursor, signal),
      resolveLink: async (url, signal) => resolveLink(await connect(), url, signal),
      async *list({ remoteId }, signal) {
        yield* listDocuments(await connect(), context, remoteId, signal);
      },
      verify: async (documents, signal) => verifyDocuments(await connect(), documents, signal),
      open: async (document, options) => openDocument(await connect(), document, options),
    },
  };
}

async function createClient(context: ConnectorSessionContext): Promise<WebDavClient> {
  const account = readAccount(await context.secrets.read());
  if (!account) throw new ConnectorError("signed-out");
  return new WebDavClient(context, account);
}
