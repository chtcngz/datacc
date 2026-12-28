import { useEffect, useRef } from 'react';
import type { ThemeMode } from '../types';
import { PanelFrame, type PanelOpening } from './PanelFrame';

interface NatsWorkspaceProps extends PanelOpening {
  theme: ThemeMode;
  hidden: boolean;
  onEditConnection: () => void;
  onDisconnected: () => void;
}

/** The NATS screen (public/panels/nats). */
export function NatsWorkspace({ theme, hidden, onEditConnection, onDisconnected, ...opening }: NatsWorkspaceProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const actions = useRef({ onEditConnection, onDisconnected });
  actions.current = { onEditConnection, onDisconnected };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== window.location.origin) return;
      const msg = event.data as { type?: string } | null;
      if (msg?.type === 'nats-reopen') actions.current.onEditConnection();
      if (msg?.type === 'nats-closed') actions.current.onDisconnected();
      // Rıhtım, which shows datacc in a frame, lists the changes that were made.
      if (msg?.type === 'nats-done' && window.parent !== window) window.parent.postMessage(msg, '*');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return <PanelFrame engine="nats" theme={theme} hidden={hidden} frameRef={frameRef} {...opening} />;
}
