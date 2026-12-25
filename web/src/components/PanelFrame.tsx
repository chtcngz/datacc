import type { Ref } from 'react';
import { getAuthToken } from '../api';
import { ENGINE_LABEL } from '../engines';
import { panelHash } from '../panelAddress';
import type { ThemeMode } from '../types';

declare global {
  interface Window {
    /** Asked by the page in the frame, which is of the same origin. The token is in memory only. */
    dataccToken?: () => string;
  }
}

window.dataccToken = getAuthToken;

interface PanelFrameProps {
  engine: 'kafka' | 'nats';
  theme: ThemeMode;
  hidden: boolean;
  frameRef: Ref<HTMLIFrameElement>;
}

/** A screen that is a page of its own (public/panels), kept as it is while another engine is in view. */
export function PanelFrame({ engine, theme, hidden, frameRef }: PanelFrameProps) {
  return (
    <iframe
      ref={frameRef}
      className="panel-frame"
      title={ENGINE_LABEL[engine]}
      hidden={hidden}
      src={`./panels/${engine}/index.html${panelHash(window.location.hash, theme)}`}
    />
  );
}
