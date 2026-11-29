// Traduction a l'affichage (appli client). Les ecrans restent ecrits en francais : Text, TextInput et Alert d'ici
// remplacent le texte connu quand la langue est l'anglais ; un texte absent du dictionnaire reste en francais.
// Sans appel a useLanguage() (appli chauffeur), la langue reste le francais.
const React = require('react');
const RN = require('react-native');
const { EXACT, PATTERNS } = require('./i18n-en');

let lang = 'fr';
const getLang = () => lang;
const locale = () => (lang === 'en' ? 'en-GB' : 'fr-FR');

function tr(s) {
  if (lang !== 'en' || typeof s !== 'string') return s;
  const key = s.trim();
  if (!key) return s;
  let out = EXACT[key];
  if (out === undefined) {
    const found = PATTERNS.find(([re]) => re.test(key));
    if (found) out = key.replace(found[0], typeof found[1] === 'function' ? (...m) => found[1](tr, ...m) : found[1]);
  }
  return out === undefined ? s : s.replace(key, () => out);
}

// Un texte compose (« Dans {n} jours ») est d'abord essaye en entier, puis morceau par morceau.
function trChildren(c) {
  if (!Array.isArray(c)) return tr(c);
  if (c.every((x) => x == null || x === false || typeof x === 'string' || typeof x === 'number')) {
    const joined = c.filter((x) => x !== false && x != null).join('');
    const t = tr(joined);
    if (t !== joined) return t;
  }
  return c.map(trChildren);
}

const Text = React.forwardRef(({ children, ...props }, ref) => React.createElement(RN.Text, { ...props, ref }, lang === 'en' ? trChildren(children) : children));
const TextInput = React.forwardRef((props, ref) => React.createElement(RN.TextInput, { ...props, ref, placeholder: tr(props.placeholder) }));
const Alert = {
  alert: (title, message, buttons, options) => RN.Alert.alert(tr(title), tr(message), buttons?.map((b) => ({ ...b, text: tr(b.text) })), options),
};

// Francais si le telephone est en francais, anglais sinon ; le choix fait dans l'appli est garde.
function deviceLang() {
  try { return /^fr/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'fr' : 'en'; } catch { return 'fr'; }
}
function useLanguage() {
  const AsyncStorage = require('@react-native-async-storage/async-storage').default;
  const [pref, setPref] = React.useState(null);
  React.useEffect(() => {
    AsyncStorage.getItem('lang').catch(() => null).then((v) => setPref(['fr', 'en'].includes(v) ? v : deviceLang()));
  }, []);
  if (pref) lang = pref;
  const choose = (v) => { setPref(v); AsyncStorage.setItem('lang', v).catch(() => {}); };
  return { lang: pref ?? 'fr', choose, loaded: !!pref };
}

// Choix de la langue : « Français | English ».
function LanguageSwitch({ value, onChange, color, accent }) {
  const h = React.createElement;
  return h(RN.View, { style: { flexDirection: 'row', justifyContent: 'center', gap: 10 } },
    [['fr', 'Français'], ['en', 'English']].map(([code, label]) => h(RN.TouchableOpacity, {
      key: code, onPress: () => onChange(code), accessibilityRole: 'button', accessibilityState: { selected: value === code },
      style: { paddingVertical: 10, paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: value === code ? accent : color },
    }, h(RN.Text, { style: { color: value === code ? accent : color, fontWeight: value === code ? '700' : '500' } }, label))));
}

module.exports = { tr, getLang, locale, Text, TextInput, Alert, useLanguage, LanguageSwitch };
