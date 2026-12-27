import { useCallback, useEffect, useState } from 'react';
import { api, messageOf } from './api';
import type { DeviceDetail } from './types';

/* The detail of one phone, asked again every few seconds while the page is open. */
export function useDeviceDetail(id: string | null, every = 5000) {
  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!id) return;
    try {
      setDetail(await api<DeviceDetail>('GET', `/devices/${id}`));
      setError('');
    } catch (reason) {
      setError(messageOf(reason));
    }
  }, [id]);
  useEffect(() => {
    if (!id) return;
    void load();
    const timer = setInterval(() => !document.hidden && void load(), every);
    return () => clearInterval(timer);
  }, [id, every, load]);
  return { detail, error, load };
}
