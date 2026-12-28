import { useEffect, useRef } from 'react';
import type { ThemeMode } from '../types';
import { PanelFrame, type PanelOpening } from './PanelFrame';

/** Favorites and saved filters, by cluster, until the page is loaded again. */
const preferences = new Map<string, unknown>();

interface KafkaWorkspaceProps extends PanelOpening {
  theme: ThemeMode;
  hidden: boolean;
  onEditConnection: () => void;
}

/** The Kafka screen (public/panels/kafka). */
export function KafkaWorkspace({ theme, hidden, onEditConnection, ...opening }: KafkaWorkspaceProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const editRef = useRef(onEditConnection);
  editRef.current = onEditConnection;

  useEffect(() => {
    // Rıhtım, which shows datacc in a frame, keeps the favorites and filters over a restart.
    const host = window.parent === window ? null : window.parent;
    const onMessage = (event: MessageEvent) => {
      const panel = frameRef.current?.contentWindow;
      const msg = event.data as { type?: string; cluster?: string; prefs?: unknown } | null;
      if (!panel || typeof msg?.cluster !== 'string' || !msg.cluster || msg.cluster.length > 256) return;
      if (event.source === panel && event.origin === window.location.origin) {
        if (msg.type === 'kafka-reopen') {
          editRef.current();
        } else if (msg.type === 'kafka-save') {
          preferences.set(msg.cluster, msg.prefs);
          host?.postMessage(msg, '*');
        } else if (msg.type === 'kafka-load') {
          const prefs = preferences.get(msg.cluster);
          if (prefs) panel.postMessage({ type: 'kafka-settings', cluster: msg.cluster, prefs }, window.location.origin);
          else host?.postMessage(msg, '*');
        }
      } else if (host && event.source === host && msg.type === 'kafka-settings' && msg.prefs) {
        preferences.set(msg.cluster, msg.prefs);
        panel.postMessage(msg, window.location.origin);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return <PanelFrame engine="kafka" theme={theme} hidden={hidden} frameRef={frameRef} {...opening} />;
}
