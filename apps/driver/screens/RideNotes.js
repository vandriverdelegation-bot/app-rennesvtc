import { useEffect, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { theme, themedStyles } from '@app-rennesvtc/shared';

// « Notes entre chauffeurs » d'une course (texte libre : consigne ou information) : petit onglet repliable. Jamais visible du client (controle par le serveur).
export default function RideNotes({ session, rideId }) {
  const [note, setNote] = useState(null); // null = pas encore lue (ou serveur indisponible)
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = `${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/rides/${rideId}/note`;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` };

  async function load() {
    try {
      const res = await fetch(url, { headers });
      if (!res.ok) return;
      const data = await res.json();
      setNote(data);
      setText(data.body);
    } catch (e) {
      // reseau instable : relu a l'ouverture
    }
  }

  useEffect(() => { load(); }, [rideId]);

  function toggle() {
    if (!open) load(); // un collegue a pu la modifier entre-temps
    setError('');
    setOpen(!open);
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ body: text }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Enregistrement impossible.');
      await load();
      setOpen(false);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  }

  return (
    <View style={styles.box}>
      <TouchableOpacity style={styles.head} onPress={toggle} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Text style={styles.title}>Notes entre chauffeurs{note?.body ? ' ●' : ''}</Text>
        <Text style={styles.title}>{open ? '▴' : '▾'}</Text>
      </TouchableOpacity>
      {!open && note?.body ? <Text style={styles.preview} numberOfLines={3}>{note.body}</Text> : null}
      {open ? (
        <View style={{ gap: 8 }}>
          <TextInput style={styles.input} value={text} onChangeText={setText} multiline maxLength={1000} placeholder="Consigne ou information pour un collègue, par exemple : code du portail, attendre côté parking. Jamais visible du client." placeholderTextColor={theme.colors.textMuted} />
          {note?.by ? <Text style={styles.meta}>Dernière modification : {note.by}</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <TouchableOpacity style={styles.save} onPress={save} disabled={busy} accessibilityRole="button">
            <Text style={styles.saveText}>{busy ? '...' : 'Enregistrer la consigne'}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = themedStyles(() => ({
  box: { borderWidth: 1, borderColor: theme.colors.cardBorder, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6, gap: 6 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 40 },
  title: { color: theme.colors.accent, fontWeight: '700', fontSize: 14 },
  preview: { color: theme.colors.text, fontSize: 14, paddingBottom: 6 },
  input: { minHeight: 80, textAlignVertical: 'top', borderWidth: 1, borderColor: theme.colors.inputBorder, backgroundColor: theme.colors.input, borderRadius: theme.radius, padding: 10, color: theme.colors.text },
  meta: { color: theme.colors.textMuted, fontSize: 12 },
  save: { alignItems: 'center', backgroundColor: theme.colors.accent, borderRadius: theme.radius, paddingVertical: 12, marginBottom: 6 },
  saveText: { color: theme.colors.accentText, fontWeight: '700' },
  error: { color: theme.colors.error, fontSize: 13 },
}));
