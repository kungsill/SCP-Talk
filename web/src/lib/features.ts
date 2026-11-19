import { useEffect, useState } from 'react';
import { api, type ServerInfo } from './api';

// Features the server can switch off (config\scptalk.env). Read once per page.
let info: Promise<ServerInfo | null> | null = null;

export function serverInfoOnce(): Promise<ServerInfo | null> {
  if (!info) {
    info = api.serverInfo().catch(() => {
      info = null;
      return null;
    });
  }
  return info;
}

/**
 * Whether approvals (and attendance corrections through them) are on.
 * Hidden until the server says so, so a switched-off feature never flashes.
 */
export function useApprovalsEnabled(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void serverInfoOnce().then((i) => live && setOn(i?.approvals !== false && !!i));
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** The terms version people must accept ('' = not asked, or still loading). */
export function useTermsVersion(): string {
  const [v, setV] = useState('');
  useEffect(() => {
    let live = true;
    void serverInfoOnce().then((i) => live && setV(i?.termsVersion ?? ''));
    return () => {
      live = false;
    };
  }, []);
  return v;
}

/** Whether the online-training system is connected (shown in the knowledge base). */
export function useTrainingEnabled(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void serverInfoOnce().then((i) => live && setOn(!!i?.training));
    return () => {
      live = false;
    };
  }, []);
  return on;
}
