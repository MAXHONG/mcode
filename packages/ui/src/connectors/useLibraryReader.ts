import { useEffect, useState } from "react";
import { LIBRARY_BROADCAST_CHANNEL } from "@mcode/services";
import { subscribeServiceChanges } from "@/panel-kit/index.js";
import { reportConnectorFailure } from "./connectorErrors.js";
import { useConnectorServices } from "./useConnectorServices.js";

/** 资料库里指定的整理模型。unknown：还没读到或读不到，不能说成没有指定。 */
export type LibraryReader =
  | { state: "unknown" }
  | { state: "none" }
  | { state: "selected"; modelId: string };

export function useLibraryReader(): LibraryReader {
  const { library, broadcast } = useConnectorServices();
  const [reader, setReader] = useState<LibraryReader>({ state: "unknown" });
  useEffect(() => {
    if (!library || !broadcast) return;
    let serial = 0;
    const read = async () => {
      const request = ++serial;
      try {
        const { readerModel } = (await library.getOverview()).settings;
        if (request !== serial) return;
        setReader(
          readerModel ? { state: "selected", modelId: readerModel.modelId } : { state: "none" },
        );
      } catch (error) {
        if (request === serial) reportConnectorFailure("library-model", error);
      }
    };
    void read();
    const unsubscribe = subscribeServiceChanges(
      broadcast,
      LIBRARY_BROADCAST_CHANNEL,
      () => void read(),
    );
    return () => {
      serial++;
      unsubscribe();
    };
  }, [broadcast, library]);
  return reader;
}
