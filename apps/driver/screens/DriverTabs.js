import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { theme, themedStyles } from '@app-rennesvtc/shared';
import { Icon } from '../icons';

const ITEMS = [
  { key: 'courses', label: 'Courses', icon: 'car' },
  { key: 'map', label: 'Carte', icon: 'route' },
  { key: 'calendar', label: 'Calendrier', icon: 'calendar' },
  { key: 'messages', label: 'Messages', icon: 'message' },
  { key: 'profile', label: 'Profil', icon: 'user' },
];

// Barre du bas du chauffeur : Courses, Carte, Calendrier, Messages, Profil.
// Compte proprietaire seulement : bouton Back-office au centre exact (trois onglets a gauche, deux a droite).
export default function DriverTabs({ active, onPress, unread, isOwner }) {
  const tab = (it) => {
    const on = it.key === active;
    return (
      <TouchableOpacity key={it.key} style={styles.item} onPress={() => onPress(it.key)} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={it.label}>
        <View>
          <Icon name={it.icon} color={on ? 'g' : 'm'} size={24} />
          {it.key === 'messages' && unread ? <View style={styles.badge}><Text style={styles.badgeText}>{unread > 9 ? '9+' : unread}</Text></View> : null}
        </View>
        <Text style={[styles.label, on && styles.labelOn]} numberOfLines={1} adjustsFontSizeToFit>{it.label}</Text>
      </TouchableOpacity>
    );
  };
  if (!isOwner) return <View style={styles.bar}>{ITEMS.map(tab)}</View>;
  const on = active === 'backoffice';
  return (
    <View style={styles.bar}>
      <View style={styles.half}>{ITEMS.slice(0, 3).map(tab)}</View>
      <TouchableOpacity style={styles.center} onPress={() => onPress('backoffice')} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel="Back-office">
        <View style={[styles.centerRound, on && styles.centerRoundOn]}>
          <Icon name="grid" color="k" size={26} />
        </View>
        <Text style={[styles.label, styles.labelOn]} numberOfLines={1} adjustsFontSizeToFit>Back-office</Text>
      </TouchableOpacity>
      <View style={styles.half}>{ITEMS.slice(3).map(tab)}</View>
    </View>
  );
}

const styles = themedStyles(() => ({
  bar: { width: '100%', flexDirection: 'row', justifyContent: 'space-around', paddingTop: 8, paddingBottom: 10, backgroundColor: theme.colors.card, borderTopWidth: 1, borderTopColor: theme.colors.cardBorder },
  item: { flex: 1, alignItems: 'center', gap: 3, minHeight: 48 },
  half: { flex: 1, flexDirection: 'row', justifyContent: 'space-around' },
  center: { width: 72, alignItems: 'center', gap: 2, marginTop: -26 },
  centerRound: { width: 54, height: 54, borderRadius: 27, backgroundColor: theme.colors.accent, borderWidth: 4, borderColor: theme.colors.card, alignItems: 'center', justifyContent: 'center' },
  centerRoundOn: { borderColor: theme.colors.accentLight },
  label: { color: theme.colors.textMuted, fontSize: 11 },
  labelOn: { color: theme.colors.accent, fontWeight: '700' },
  badge: { position: 'absolute', top: -4, right: -10, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: '#FF4D4D', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
}));
