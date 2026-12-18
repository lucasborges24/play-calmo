import { useEffect, useMemo } from 'react';

import { useTodayPlan } from '@/db/queries/daily-plan';
import { getTodayDateString } from '@/features/timeline/planner';

const GUARD_URL = 'http://127.0.0.1:8766/today';
const RESEND_MS = 5 * 60 * 1000;

// Conta ao guarda do PC quais vídeos estão no Hoje: esses abrem no YouTube sem o portão de intenção.
export function TodayGuardSync() {
  const date = getTodayDateString();
  const { data } = useTodayPlan(date);
  const key = useMemo(
    () =>
      (data?.videos ?? [])
        .map((video) => video.videoId)
        .sort()
        .join(','),
    [data],
  );

  useEffect(() => {
    const send = () => {
      // no-cors + text/plain: sem preflight; o guarda confere a origem.
      void fetch(GUARD_URL, {
        body: JSON.stringify({ date, ids: key ? key.split(',') : [] }),
        headers: { 'content-type': 'text/plain' },
        method: 'POST',
        mode: 'no-cors',
      }).catch(() => undefined);
    };
    send();
    const timer = setInterval(send, RESEND_MS);
    return () => clearInterval(timer);
  }, [date, key]);

  return null;
}
