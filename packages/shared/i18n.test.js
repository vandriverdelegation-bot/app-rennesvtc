// Verification de la traduction. Lancer avec : node packages/shared/i18n.test.js
const assert = require('assert');
const Module = require('module');

const alerts = [];
const fakes = {
  react: { createElement: (type, props, children) => ({ type, props, children }), forwardRef: (fn) => (props) => fn(props, null), useState: () => ['en', () => {}], useEffect: () => {} },
  'react-native': { Text: 'Text', TextInput: 'TextInput', Alert: { alert: (...a) => alerts.push(a) } },
  '@react-native-async-storage/async-storage': { default: {} },
};
const load = Module._load;
Module._load = function (name, ...rest) { return fakes[name] ?? load.call(this, name, ...rest); };

const i18n = require('./i18n');
const { Text, TextInput, Alert, tr } = i18n;

// Francais tant que l'appli n'a pas choisi : l'appli chauffeur n'est pas traduite.
assert.strictEqual(tr('Mode clair'), 'Mode clair');
assert.strictEqual(i18n.locale(), 'fr-FR');

i18n.useLanguage(); // la preference lue est « en »
assert.strictEqual(i18n.locale(), 'en-GB');
assert.strictEqual(tr('Mode clair'), 'Light mode');
assert.strictEqual(tr('  Mode clair '), '  Light mode ', 'les espaces autour sont gardes');
assert.strictEqual(tr('Rue de la Paix'), 'Rue de la Paix', 'texte inconnu laisse tel quel');
assert.strictEqual(tr('Dans 3 jours'), 'In 3 days');
assert.strictEqual(tr('2 passagers'), '2 passengers');
assert.strictEqual(tr('1 bagage'), '1 bag');
assert.strictEqual(tr('+ Ajouter votre vol'), '+ Add your flight number');
assert.strictEqual(tr('Train 8601 · Modifier'), 'Train 8601 · Edit');
assert.strictEqual(tr('Activation impossible : Indisponible dans Expo Go.'), 'Activation failed: Not available in Expo Go.');
assert.strictEqual(tr('Numéro de vol (facultatif) : votre chauffeur suivra son horaire d\'arrivée.'), 'Flight number (optional): your driver will follow its arrival time.');
assert.strictEqual(Text({ children: ['Prix estime : ', 45, ' €'] }).children, 'Estimated price: 45 €', 'texte compose traduit en entier');
assert.deepStrictEqual(Text({ children: ['Janvier', ' ', 2027] }).children, ['January', ' ', 2027], 'sinon morceau par morceau');
assert.strictEqual(TextInput({ placeholder: 'Mot de passe' }).props.placeholder, 'Password');
Alert.alert('Se déconnecter ?', undefined, [{ text: 'Annuler' }]);
assert.strictEqual(alerts[0][0], 'Sign out?');
assert.strictEqual(alerts[0][2][0].text, 'Cancel');

console.log('i18n: OK');
