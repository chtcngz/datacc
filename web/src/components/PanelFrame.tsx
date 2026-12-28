import { useEffect, useRef, useState, type RefObject } from 'react';
import { getAuthToken } from '../api';
import { ENGINE_LABEL } from '../engines';
import { panelHash } from '../panelAddress';
import { DoubleShift } from '../searchRank';
import type { ThemeMode } from '../types';

declare global {
  interface Window {
    /** Asked by the page in the frame, which is of the same origin. The token is in memory only. */
    dataccToken?: () => string;
  }
}

window.dataccToken = getAuthToken;

interface PanelFrameProps extends PanelOpening {
  engine: 'kafka' | 'nats';
  theme: ThemeMode;
  hidden: boolean;
  frameRef: RefObject<HTMLIFrameElement>;
}

export interface PanelOpening {
  /** What the search found, for the page to open; told once, and then onOpened is called. */
  open: string | null;
  onOpened: () => void;
  /** Shift was pressed twice in the page. */
  onSearch: () => void;
}

/** The keys pressed in a frame do not reach the page around it: the search is called from there too. */
function hearDoubleShift(page: Window, search: () => void): void {
  const taps = new DoubleShift();
  const inDialog = () => page.document.querySelector('dialog[open]') !== null;
  page.addEventListener('keydown', (e) => {
    if (taps.down(e.key, e.repeat, e.timeStamp) && !inDialog()) e.preventDefault();
  });
  page.addEventListener('keyup', (e) => {
    if (taps.up(e.key, e.timeStamp) && !inDialog()) search();
  });
  page.addEventListener('mousedown', () => taps.interrupt(), true);
  page.addEventListener('blur', () => taps.interrupt());
}

/** A screen that is a page of its own (public/panels), kept as it is while another engine is in view. */
export function PanelFrame({ engine, theme, hidden, frameRef, open, onOpened, onSearch }: PanelFrameProps) {
  const [loaded, setLoaded] = useState(false);
  const actions = useRef({ onOpened, onSearch });
  actions.current = { onOpened, onSearch };
  useEffect(() => {
    if (!loaded || open === null) return;
    frameRef.current?.contentWindow?.postMessage({ type: `${engine}-open`, name: open }, window.location.origin);
    actions.current.onOpened();
  }, [loaded, open, engine, frameRef]);
  return (
    <iframe
      ref={frameRef}
      className="panel-frame"
      title={ENGINE_LABEL[engine]}
      hidden={hidden}
      onLoad={(e) => {
        const page = e.currentTarget.contentWindow;
        if (page) hearDoubleShift(page, () => actions.current.onSearch());
        setLoaded(true);
      }}
      src={`./panels/${engine}/index.html${panelHash(window.location.hash, theme)}`}
    />
  );
}
