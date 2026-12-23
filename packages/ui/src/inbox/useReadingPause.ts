import { useEffect, useState } from "react";

const READING_PAUSE_MS = 1_000;

/**
 * 要用户确认的内容刚显示出来或刚换过，还来不及看。双击的第二下、已经按下去的手指都落在这段
 * 时间里，不能算确认。shown 是正在显示的这份内容的编号，换了内容就换一个。
 */
export function useReadingPause(shown: string | number | null): boolean {
  const [readable, setReadable] = useState<string | number | null>(null);
  useEffect(() => {
    if (shown === null) return;
    const timer = setTimeout(() => setReadable(shown), READING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown !== null && shown !== readable;
}
