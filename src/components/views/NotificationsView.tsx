'use client';

import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { useAppStore, apiFetch, cachedApiFetch } from '@/lib/store';
import { relativeTime } from './view-utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { isFirebasePushConfigured, enableWebPush, disableWebPush } from '@/lib/firebase-client';
import { Bell, BellOff, Check, CheckCheck, Info, AlertTriangle, Gift, Megaphone, Trash2 } from 'lucide-react';

const pageVariants = {
  initial: { opacity: 0, y: 20 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.3 } },
  exit: { opacity: 0, y: -20, transition: { duration: 0.2 } },
};

const notifIcon: Record<string, { icon: React.ReactNode; color: string }> = {
  INFO: { icon: <Info className="h-4 w-4" />, color: 'text-blue-400 bg-blue-400/10' },
  WARNING: { icon: <AlertTriangle className="h-4 w-4" />, color: 'text-amber-400 bg-amber-400/10' },
  SUCCESS: { icon: <Gift className="h-4 w-4" />, color: 'text-emerald-400 bg-emerald-400/10' },
  ANNOUNCEMENT: { icon: <Megaphone className="h-4 w-4" />, color: 'text-purple-400 bg-purple-400/10' },
};

export function NotificationsView() {
  const { notifications: appNotifications, setNotifications, unreadCount } = useAppStore();
  const [notifications, setLocalNotifications] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');

  useEffect(() => {
    setPushEnabled(isFirebasePushConfigured && typeof Notification !== 'undefined' && Notification.permission === 'granted');
  }, []);

  const handlePushToggle = async () => {
    setPushBusy(true);
    setPushError('');
    try {
      if (pushEnabled) {
        await disableWebPush();
        setPushEnabled(false);
      } else {
        await enableWebPush();
        setPushEnabled(true);
      }
    } catch (error) {
      setPushError(error instanceof Error ? error.message : 'La configuration des notifications a échoué.');
    } finally {
      setPushBusy(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await cachedApiFetch<{ notifications: any[]; unreadCount: number }>('/api/notifications');
      setLocalNotifications(data.notifications || []);
      setNotifications(data.notifications || [], data.unreadCount || 0);
      setLoadError('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Impossible de charger les notifications.');
    } finally { setLoading(false); }
  }, [setNotifications]);

  useEffect(() => {
    let mounted = true;
    Promise.resolve().then(() => { if (mounted) load(); });
    return () => { mounted = false; };
  }, [load]);

  useEffect(() => {
    setLocalNotifications(appNotifications);
  }, [appNotifications]);

  const handleMarkRead = async (id: string) => {
    try {
      await apiFetch('/api/notifications', {
        method: 'PUT',
        body: JSON.stringify({ id, status: 'READ' }),
      });
      setLocalNotifications((prev) => prev.map((n) => n.id === id ? { ...n, status: 'READ' } : n));
      const current = useAppStore.getState();
      setNotifications(
        current.notifications.map((n) => n.id === id ? { ...n, status: 'READ' } : n),
        Math.max(0, current.unreadCount - 1)
      );
    } catch { /* ignore */ }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiFetch('/api/notifications', {
        method: 'PUT',
        body: JSON.stringify({ markAll: true }),
      });
      setLocalNotifications((prev) => prev.map((n) => ({ ...n, status: 'READ' })));
      const current = useAppStore.getState();
      setNotifications(current.notifications.map((n) => ({ ...n, status: 'READ' })), 0);
    } catch { /* ignore */ }
  };

  const unread = unreadCount;

  return (
    <motion.div {...pageVariants} className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Bell className="h-6 w-6 text-[var(--feua-gold)]" />
          Notifications
          {unread > 0 && (
            <Badge className="bg-red-500 text-white text-xs ml-1">{unread}</Badge>
          )}
        </h1>
        {unread > 0 && (
          <Button variant="outline" size="sm" onClick={handleMarkAllRead}>
            <CheckCheck className="mr-2 h-4 w-4" />
            Tout marquer comme lu
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold">Notifications sur cet appareil</p>
            <p className="text-sm text-muted-foreground">
              {isFirebasePushConfigured
                ? 'Recevez une alerte navigateur pour les nouveaux messages.'
                : 'Firebase doit être configuré par l’administrateur avant activation.'}
            </p>
            {pushError && <p role="alert" className="mt-1 text-sm text-destructive">{pushError}</p>}
          </div>
          <Button onClick={handlePushToggle} disabled={!isFirebasePushConfigured || pushBusy} variant={pushEnabled ? 'outline' : 'default'}>
            {pushEnabled ? <BellOff className="mr-2 h-4 w-4" /> : <Bell className="mr-2 h-4 w-4" />}
            {pushBusy ? 'Configuration…' : pushEnabled ? 'Désactiver' : 'Activer'}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loadError && <div role="alert" className="m-4 flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"><span>{loadError}</span><Button variant="outline" size="sm" onClick={() => void load()}>Réessayer</Button></div>}
          {loading ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
          ) : loadError ? null : notifications.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <div className="h-16 w-16 rounded-full bg-muted flex items-center justify-center mb-4">
                <BellOff className="h-8 w-8 text-muted-foreground" />
              </div>
              <p className="font-semibold text-muted-foreground">Aucune notification</p>
              <p className="text-sm text-muted-foreground/60 mt-1">Vous êtes à jour !</p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {notifications.map((notif) => {
                const iconConfig = notifIcon[notif.channel || 'INFO'] || notifIcon['INFO'];
                const isUnread = notif.status === 'UNREAD';
                return (
                  <motion.div
                    key={notif.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className={`flex items-start gap-4 p-4 hover:bg-muted/50 transition-colors ${isUnread ? 'bg-[var(--feua-green-light)]/30 dark:bg-[var(--feua-green)]/5' : ''}`}
                  >
                    <div className={`flex-shrink-0 h-9 w-9 rounded-full flex items-center justify-center ${iconConfig.color}`}>
                      {iconConfig.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className={`text-sm font-semibold ${isUnread ? 'text-foreground' : 'text-muted-foreground'}`}>
                            {notif.title}
                          </p>
                          <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{notif.content}</p>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <span className="text-[10px] text-muted-foreground whitespace-nowrap">{relativeTime(notif.createdAt)}</span>
                          {isUnread && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-[var(--feua-green)] hover:bg-[var(--feua-green-light)]"
                              onClick={() => handleMarkRead(notif.id)}
                              title="Marquer comme lu"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                    {isUnread && (
                      <div className="flex-shrink-0 h-2.5 w-2.5 rounded-full bg-[var(--feua-gold)] mt-1 animate-pulse" />
                    )}
                  </motion.div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </motion.div>
  );
}
