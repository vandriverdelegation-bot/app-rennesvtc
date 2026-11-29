import { useEffect, useState } from 'react';
import { Modal, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { theme, themedStyles } from '@app-rennesvtc/shared';
import { Text } from '@app-rennesvtc/shared/i18n';
import { Icon } from '../icons';

const STEPS = [
  { icon: 'pin', title: 'Réservez en quelques clics', text: 'Indiquez le départ et la destination, choisissez le véhicule : le prix est annoncé avant de commander.' },
  { icon: 'van', title: 'Suivez votre chauffeur', text: 'Dès que la course est acceptée, voyez le véhicule, suivez son arrivée et échangez par message.' },
  { icon: 'user', title: 'Tout au même endroit', text: 'Retrouvez vos réservations et votre historique, et modifiez vos informations dans « Mon compte ».' },
];
const KEY = 'tutorial_done';

// Guide de premiere utilisation (trois ecrans, « Passer » a tout moment). `replay` change pour le rouvrir depuis le compte.
export default function Tutorial({ replay = 0 }) {
  const [step, setStep] = useState(null); // null = ferme

  useEffect(() => {
    if (replay) { setStep(0); return; }
    AsyncStorage.getItem(KEY).then((done) => { if (!done) setStep(0); }).catch(() => {});
  }, [replay]);

  if (step === null) return null;
  const close = () => { setStep(null); AsyncStorage.setItem(KEY, '1').catch(() => {}); };
  const { icon, title, text } = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Icon name={icon} color="g" size={56} />
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.text}>{text}</Text>
          <View style={styles.dots}>{STEPS.map((s, i) => <View key={s.icon} style={[styles.dot, i === step && styles.dotOn]} />)}</View>
          <TouchableOpacity style={styles.next} onPress={() => (last ? close() : setStep(step + 1))} accessibilityRole="button">
            <Text style={styles.nextText}>{last ? 'Commencer' : 'Suivant'}</Text>
          </TouchableOpacity>
          {last ? null : (
            <TouchableOpacity onPress={close} accessibilityRole="button" style={{ padding: 10 }}>
              <Text style={styles.skip}>Passer</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = themedStyles(() => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 420, alignItems: 'center', gap: 14, padding: 26, borderRadius: 22, backgroundColor: theme.colors.card, borderWidth: 1, borderColor: theme.colors.cardBorder },
  title: { color: theme.colors.text, fontSize: 21, fontWeight: '700', textAlign: 'center' },
  text: { color: theme.colors.textMuted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  dots: { flexDirection: 'row', gap: 8, marginTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.cardBorder },
  dotOn: { backgroundColor: theme.colors.accent, width: 22 },
  next: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 15, borderRadius: 999, backgroundColor: theme.colors.accent },
  nextText: { color: theme.colors.accentText, fontSize: 16, fontWeight: '700' },
  skip: { color: theme.colors.textMuted, fontSize: 14 },
}));
