import { useEffect, useMemo, useState } from 'react';
import { AuthFlowContext } from './authFlowContext.js';

export function AuthFlowProvider({ children }) {
  const [flow, setFlow] = useState(null);
  useEffect(() => {
    if (!flow?.expiresAt) return undefined;
    const expiresAt = new Date(flow.expiresAt).getTime();
    if (!Number.isFinite(expiresAt)) return undefined;
    const timer = window.setTimeout(
      () => {
        setFlow((current) => (current === flow ? null : current));
      },
      Math.max(0, expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [flow]);
  const value = useMemo(() => ({ flow, setFlow, clearFlow: () => setFlow(null) }), [flow]);
  return <AuthFlowContext.Provider value={value}>{children}</AuthFlowContext.Provider>;
}
