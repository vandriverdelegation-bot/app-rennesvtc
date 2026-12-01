import { Image } from 'react-native';
import { theme } from '@app-rennesvtc/shared';

// Pictogrammes du design chauffeur (PNG : w = blanc, g = vert, m = gris, k = noir).
const ICONS = {
  calendar: { w: require('./assets/ui/calendar_w.png'), g: require('./assets/ui/calendar_g.png'), m: require('./assets/ui/calendar_m.png'), k: require('./assets/ui/calendar_k.png') },
  chevron: { w: require('./assets/ui/chevron_w.png'), g: require('./assets/ui/chevron_g.png'), m: require('./assets/ui/chevron_m.png'), k: require('./assets/ui/chevron_k.png') },
  users: { w: require('./assets/ui/users_w.png'), g: require('./assets/ui/users_g.png'), m: require('./assets/ui/users_m.png'), k: require('./assets/ui/users_k.png') },
  luggage: { w: require('./assets/ui/luggage_w.png'), g: require('./assets/ui/luggage_g.png'), m: require('./assets/ui/luggage_m.png'), k: require('./assets/ui/luggage_k.png') },
  card: { w: require('./assets/ui/card_w.png'), g: require('./assets/ui/card_g.png'), m: require('./assets/ui/card_m.png'), k: require('./assets/ui/card_k.png') },
  ban: { w: require('./assets/ui/ban_w.png'), g: require('./assets/ui/ban_g.png'), m: require('./assets/ui/ban_m.png'), k: require('./assets/ui/ban_k.png') },
  close: { w: require('./assets/ui/close_w.png'), g: require('./assets/ui/close_g.png'), m: require('./assets/ui/close_m.png'), k: require('./assets/ui/close_k.png') },
  menu: { w: require('./assets/ui/menu_w.png'), g: require('./assets/ui/menu_g.png'), m: require('./assets/ui/menu_m.png'), k: require('./assets/ui/menu_k.png') },
  route: { w: require('./assets/ui/route_w.png'), g: require('./assets/ui/route_g.png'), m: require('./assets/ui/route_m.png'), k: require('./assets/ui/route_k.png') },
  plus: { w: require('./assets/ui/plus_w.png'), g: require('./assets/ui/plus_g.png'), m: require('./assets/ui/plus_m.png'), k: require('./assets/ui/plus_k.png') },
  xcircle: { w: require('./assets/ui/xcircle_w.png'), g: require('./assets/ui/xcircle_g.png'), m: require('./assets/ui/xcircle_m.png'), k: require('./assets/ui/xcircle_k.png') },
  car: { w: require('./assets/ui/car_w.png'), g: require('./assets/ui/car_g.png'), m: require('./assets/ui/car_m.png'), k: require('./assets/ui/car_k.png') },
  tablet: { w: require('./assets/ui/tablet_w.png'), g: require('./assets/ui/tablet_g.png'), m: require('./assets/ui/tablet_m.png'), k: require('./assets/ui/tablet_k.png') },
  eye: { w: require('./assets/ui/eye_w.png'), g: require('./assets/ui/eye_g.png'), m: require('./assets/ui/eye_m.png'), k: require('./assets/ui/eye_k.png') },
  eyeoff: { w: require('./assets/ui/eyeoff_w.png'), g: require('./assets/ui/eyeoff_g.png'), m: require('./assets/ui/eyeoff_m.png'), k: require('./assets/ui/eyeoff_k.png') },
  message: { w: require('./assets/ui/message_w.png'), g: require('./assets/ui/message_g.png'), m: require('./assets/ui/message_m.png'), k: require('./assets/ui/message_k.png') },
  user: { w: require('./assets/ui/user_w.png'), g: require('./assets/ui/user_g.png'), m: require('./assets/ui/user_m.png'), k: require('./assets/ui/user_k.png') },
  grid: { w: require('./assets/ui/grid_w.png'), g: require('./assets/ui/grid_g.png'), m: require('./assets/ui/grid_m.png'), k: require('./assets/ui/grid_k.png') },
};

export const ACCEPT_ICON = require('./assets/ui/accept.png');
export const PIN_ICON = require('./assets/ui/pin_r.png');
export const HEADER_IMAGE = require('./assets/ui/header.jpg');

// color : w = adaptatif (blanc en mode sombre, texte en mode clair), white = toujours blanc (sur fond vert), g = vert, m = gris, k = noir (texte du bouton vert).
// En mode clair les pictogrammes sont recolores (tintColor) ; en mode sombre ils gardent leurs couleurs d'origine.
export function Icon({ name, color = 'w', size = 24, style }) {
  const set = ICONS[name];
  const key = color === 'white' ? 'w' : color;
  const c = theme.colors;
  const tint = theme.mode === 'light' ? { w: c.text, g: c.accent, m: c.textMuted, k: c.accentText }[color] : undefined;
  return <Image source={set[key] ?? Object.values(set)[0]} style={[{ width: size, height: size }, tint && { tintColor: tint }, style]} resizeMode="contain" />;
}
