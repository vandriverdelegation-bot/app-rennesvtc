import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { countUnread } from '@app-rennesvtc/shared';

// Messages de clients pas encore ouverts : { parCourse, total, markSeen(rideId) }.
// Relus toutes les 10 secondes ; ce qui a ete ouvert est garde sur le telephone.
export default function useUnread(session) {
  const userId = session?.user.id;
  const [incoming, setIncoming] = useState([]);
  const [seen, setSeen] = useState(null);

  useEffect(() => {
    setSeen(null);
    setIncoming([]);
    if (userId) AsyncStorage.getItem(`chat_seen_${userId}`).then((v) => setSeen(v ? JSON.parse(v) : {})).catch(() => setSeen({}));
  }, [userId]);

  useEffect(() => {
    if (!userId) return undefined;
    const load = () => fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/unread-messages`, { headers: { Authorization: `Bearer ${session.access_token}` } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data) setIncoming(data); })
      .catch(() => {});
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [userId, session?.access_token]);

  const parCourse = seen ? countUnread(incoming, seen) : {};
  const total = Object.values(parCourse).reduce((a, b) => a + b, 0);

  function markSeen(rideId) {
    const latest = incoming.filter((m) => m.ride_id === rideId).map((m) => m.created_at).sort().pop();
    if (!latest || !seen || seen[rideId] === latest) return;
    const next = { ...seen, [rideId]: latest };
    setSeen(next);
    AsyncStorage.setItem(`chat_seen_${userId}`, JSON.stringify(next)).catch(() => {});
  }

  return { parCourse, total, markSeen };
}
