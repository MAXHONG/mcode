import type { DocumentEditing } from "#src/connectors/editing.js";
import type {
  LibraryCatalog,
  LibraryModelGateway,
  LibraryRemoteIndex,
} from "#src/library/catalog.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { AssistantDatabase } from "./database.js";
import type { ShownRows } from "./shownRows.js";
import type { AssistantTimings } from "./timings.js";

/** 装配好以后各处共用的几样。 */
export interface AssistantParts {
  database: AssistantDatabase;
  editing: DocumentEditing;
  catalog: LibraryCatalog;
  gateway: LibraryModelGateway;
  remoteIndex: LibraryRemoteIndex;
  shownRows: ShownRows;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
  timings: AssistantTimings;
}
