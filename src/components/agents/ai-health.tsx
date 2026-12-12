'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Activity } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';

interface Health {
  unanswered: number;
  handoffs: number;
  ai_replies: number;
}

/** 24-hour pulse of the AI auto-reply: who is still waiting, handoffs, replies sent. */
export function AiHealthCard() {
  const t = useTranslations('Agents.health');
  const [data, setData] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/ai/health', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('http'))))
      .then((j) => alive && setData(j as Health))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  if (failed) return <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>;
  if (!data) return null;

  const stats = [
    { label: t('unanswered'), value: data.unanswered, warn: data.unanswered > 0 },
    { label: t('handoffs'), value: data.handoffs, warn: false },
    { label: t('aiReplies'), value: data.ai_replies, warn: false },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Activity className="h-4 w-4 text-primary" /> {t('title')}
        </CardTitle>
        <CardDescription>{t('unansweredHint')}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-3 gap-4">
        {stats.map((s) => (
          <div key={s.label}>
            <div className={`text-2xl font-semibold ${s.warn ? 'text-destructive' : ''}`}>
              {s.value}
            </div>
            <div className="text-xs text-muted-foreground">{s.label}</div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
